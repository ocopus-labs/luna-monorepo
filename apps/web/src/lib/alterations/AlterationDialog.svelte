<script lang="ts">
  import {
    alterationKeys,
    createAlteration,
    fetchAlterations,
    formatMoney,
    toPresentedError,
    type AlterationTicket,
    type CreateAlterationInput,
    type PolicyClient,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { ALTERATION_LIMITS, ALTERATION_WORK_KINDS } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Checkbox,
    Dialog,
    Field,
    Icon,
    IconButton,
    Input,
    Select,
    Textarea,
    toast,
  } from '@ocopus/ui';
  import { m } from '@ocopus/i18n/messages';
  import { untrack } from 'svelte';
  import { offlineState } from '$lib/offline/status.svelte';
  import { printElement } from '$lib/pos/print';
  import { failureMessage } from '$lib/print/till';
  import AlterationSlip from './AlterationSlip.svelte';
  import { NOTIFY_LANGUAGES, businessDatePlus, languageLabel, workLabel } from './format';
  import { printSlipOnDevice } from './print';

  /**
   * Take a garment in for alteration (RX-49), from the till after a sale or
   * from an order's page: the item, the work, measurements, notes, the
   * tailor, the date it is due, the charge and whether to tell the customer.
   * The charge is never an amount typed here: a catalog alteration service
   * (SAC 9988), already on this bill or on a new bill the server opens. Then
   * the slip prints (customer copy + shop copy). Online only.
   */
  interface OrderLine {
    readonly id?: string;
    readonly name: string;
    readonly menuItemId?: string | null;
    readonly cancelled?: boolean;
  }
  interface ServiceItem {
    readonly id: string;
    readonly name: string;
    /** The catalog price, formatted. */
    readonly priceLabel: string;
  }
  interface Props {
    open: boolean;
    client: PolicyClient;
    businessId: string;
    businessName: string;
    timezone: string;
    tenant: string;
    order: {
      readonly id: string;
      readonly customerId?: string | null;
      readonly lines: readonly OrderLine[];
    };
    /** The catalog's alteration services (tax code SAC 9987/9988). */
    serviceItems: readonly ServiceItem[];
    /** Preselect this garment line. */
    lineId?: string | null;
    onCreated?: (ticket: AlterationTicket) => void;
  }
  let {
    open = $bindable(false),
    client,
    businessId,
    businessName,
    timezone,
    tenant,
    order,
    serviceItems,
    lineId = null,
    onCreated,
  }: Props = $props();

  const queryClient = useQueryClient();
  // The order's tickets (charge lines already used) and the team (tailors).
  const existing = createQuery(() => ({
    queryKey: alterationKeys.list(businessId, { orderId: order.id }),
    queryFn: () => fetchAlterations(client, businessId, { orderId: order.id }),
    enabled: open,
  }));

  const serviceIds = $derived(new Set(serviceItems.map((s) => s.id)));
  const live = $derived(order.lines.filter((l) => !!l.id && !l.cancelled));
  const garments = $derived(live.filter((l) => !l.menuItemId || !serviceIds.has(l.menuItemId)));
  const usedCharges = $derived(
    new Set(
      (existing.data?.tickets ?? [])
        .filter((t) => t.status !== 'cancelled' && t.charge)
        .map((t) => t.charge!.orderItemId),
    ),
  );
  const chargeLines = $derived(
    live.filter((l) => l.menuItemId && serviceIds.has(l.menuItemId) && !usedCharges.has(l.id!)),
  );

  let garmentId = $state('');
  let work = $state<string[]>([]);
  let description = $state('');
  let rows = $state<{ label: string; value: string }[]>([]);
  let notes = $state('');
  let tailor = $state('');
  let tailorName = $state('');
  let dueDate = $state('');
  let charge = $state('none');
  let notify = $state(false);
  let locale = $state<(typeof NOTIFY_LANGUAGES)[number]>('en');
  let busy = $state(false);
  let touched = $state(false);
  let error = $state<string | null>(null);
  let created = $state.raw<AlterationTicket | null>(null);
  let slipRef = $state<HTMLElement | null>(null);
  let printing = $state(false);
  /** One key per attempt: a retry returns the same ticket and charge bill. */
  let attemptKey = $state('');

  const minDate = $derived(businessDatePlus(timezone, 0));
  // Reset only when the dialog opens (not when the menu or lines refresh).
  $effect(() => {
    if (open) untrack(reset);
  });
  function reset() {
    {
      attemptKey = crypto.randomUUID();
      garmentId =
        lineId && garments.some((g) => g.id === lineId) ? lineId : (garments[0]?.id ?? '');
      work = [];
      description = '';
      rows = [{ label: '', value: '' }];
      notes = '';
      tailor = '';
      tailorName = '';
      dueDate = businessDatePlus(timezone, 3);
      charge = 'none';
      notify = !!order.customerId;
      locale = 'en';
      touched = false;
      error = null;
      created = null;
    }
  }
  // A service line already on the bill is the usual charge: offer it first.
  $effect(() => {
    if (open && charge === 'none' && chargeLines.length === 1 && !touched) {
      charge = `line:${chargeLines[0]!.id}`;
    }
  });

  const tailorOptions = $derived([
    { value: '', label: m.orders_alt_tailor_none() },
    ...(existing.data?.tailors ?? []).map((t) => ({ value: t.userId, label: t.name || t.userId })),
    { value: 'external', label: m.orders_alt_tailor_external() },
  ]);
  const chargeOptions = $derived([
    { value: 'none', label: m.orders_alt_charge_none() },
    ...chargeLines.map((l) => ({
      value: `line:${l.id}`,
      label: m.orders_alt_charge_line({ item: l.name }),
    })),
    ...serviceItems.map((s) => ({
      value: `separate:${s.id}`,
      label: `${m.orders_alt_charge_separate({ item: s.name })} · ${s.priceLabel}`,
    })),
  ]);
  const garmentOptions = $derived(garments.map((g) => ({ value: g.id!, label: g.name })));
  const languageOptions = NOTIFY_LANGUAGES.map((l) => ({
    value: l,
    label: languageLabel(l),
    lang: l,
  }));

  const workInvalid = $derived(work.length === 0);
  const descInvalid = $derived(work.includes('other') && !description.trim());
  const dateInvalid = $derived(!dueDate || dueDate < minDate);
  const tailorInvalid = $derived(tailor === 'external' && !tailorName.trim());
  const invalid = $derived(
    !garmentId || workInvalid || descInvalid || dateInvalid || tailorInvalid,
  );

  function toggleWork(kind: string, on: boolean) {
    work = on ? [...new Set([...work, kind])] : work.filter((w) => w !== kind);
  }

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (invalid || busy || offlineState.active) return;
    busy = true;
    error = null;
    const [mode, ref] = charge.split(':');
    const body: CreateAlterationInput = {
      idempotencyKey: attemptKey,
      orderId: order.id,
      orderItemId: garmentId,
      work: work as CreateAlterationInput['work'],
      ...(description.trim() && { description: description.trim() }),
      measurements: rows.filter((r) => r.label.trim() || r.value.trim()),
      ...(notes.trim() && { notes: notes.trim() }),
      ...(tailor && tailor !== 'external' && { tailorUserId: tailor }),
      ...(tailor === 'external' && { tailorName: tailorName.trim() }),
      dueDate,
      notifyCustomer: notify && !!order.customerId,
      ...(notify && { locale }),
      ...(mode === 'line' && ref && { charge: { mode: 'line', orderItemId: ref } }),
      ...(mode === 'separate' && ref && { charge: { mode: 'separate', menuItemId: ref } }),
    };
    try {
      created = await createAlteration(client, businessId, body);
      void queryClient.invalidateQueries({ queryKey: alterationKeys.all(businessId) });
      onCreated?.(created);
    } catch (e) {
      error = toPresentedError(e).message;
    } finally {
      busy = false;
    }
  }

  async function printSlip() {
    if (!created) return;
    printing = true;
    try {
      if (await printSlipOnDevice(created, businessName, timezone)) {
        toast.success(m.orders_alt_slip_printing());
        return;
      }
    } catch (e) {
      toast.error(m.orders_alt_print(), { description: failureMessage(e) });
      return;
    } finally {
      printing = false;
    }
    printElement(slipRef);
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="max-w-lg">
    {#if created}
      <div class="flex flex-col gap-5" data-alteration-created>
        <Dialog.Header>
          <Dialog.Title>{m.orders_alt_created_title({ number: created.number })}</Dialog.Title>
          <Dialog.Description>{m.orders_alt_created_desc()}</Dialog.Description>
        </Dialog.Header>
        {#if created.charge && !created.charge.paid}
          <Alert tone="warning" role="status">
            {m.orders_alt_balance_due_body({
              amount: formatMoney(created.charge.balanceDue, created.charge.currency),
              number: created.charge.orderNumber,
            })}
          </Alert>
        {/if}
        <Dialog.Footer>
          {#if created.charge && !created.charge.paid}
            <Button
              variant="outline"
              size="touch"
              href={`${tenant}/orders/${created.charge.orderId}`}
              >{m.orders_alt_take_payment()}</Button
            >
          {/if}
          <Button
            variant="outline"
            size="touch"
            loading={printing}
            onclick={printSlip}
            data-alteration-print><Icon name="printer" size={20} />{m.orders_alt_print()}</Button
          >
          <Button size="touch" onclick={() => (open = false)}>{m.common_done()}</Button>
        </Dialog.Footer>
      </div>
    {:else}
      <form class="flex flex-col gap-5" onsubmit={submit} novalidate data-alteration-form>
        <Dialog.Header>
          <Dialog.Title>{m.orders_alt_dialog_title()}</Dialog.Title>
          <Dialog.Description>{m.orders_alt_dialog_desc()}</Dialog.Description>
        </Dialog.Header>
        {#if offlineState.active}
          <Alert tone="warning" role="status">{m.orders_alt_offline()}</Alert>
        {/if}
        <Field.Root required invalid={touched && !garmentId}>
          <Field.Label>{m.orders_alt_field_item()}</Field.Label>
          <Select bind:value={garmentId} options={garmentOptions} class="h-12" />
          {#if touched && !garmentId}<Field.Error>{m.orders_alt_err_item()}</Field.Error>{/if}
        </Field.Root>

        <fieldset
          class="flex flex-col gap-2"
          aria-describedby={touched && workInvalid ? 'alt-work-error' : undefined}
        >
          <legend class="mb-2 text-sm font-medium text-foreground"
            >{m.orders_alt_field_work()}<span class="text-destructive" aria-hidden="true">*</span
            ></legend
          >
          <div class="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
            {#each ALTERATION_WORK_KINDS as kind (kind)}
              <Field.Root orientation="horizontal">
                <Checkbox
                  checked={work.includes(kind)}
                  onCheckedChange={(v) => toggleWork(kind, v === true)}
                  data-work={kind}
                />
                <Field.Label>{workLabel(kind)}</Field.Label>
              </Field.Root>
            {/each}
          </div>
          {#if touched && workInvalid}
            <p id="alt-work-error" class="text-sm text-destructive">{m.orders_alt_err_work()}</p>
          {/if}
        </fieldset>

        <Field.Root invalid={touched && descInvalid}>
          <Field.Label>{m.orders_alt_field_description()}</Field.Label>
          <Input
            bind:value={description}
            maxlength={ALTERATION_LIMITS.descriptionMax}
            class="h-12"
          />
          <Field.Description>{m.orders_alt_field_description_hint()}</Field.Description>
          {#if touched && descInvalid}<Field.Error>{m.orders_alt_err_description()}</Field.Error
            >{/if}
        </Field.Root>

        <fieldset class="flex flex-col gap-2">
          <legend class="mb-2 text-sm font-medium text-foreground"
            >{m.orders_alt_field_measurements()}</legend
          >
          {#each rows as row, i (i)}
            <div class="flex items-end gap-2">
              <Field.Root class="flex-1">
                <Field.Label class="sr-only"
                  >{m.orders_alt_measure_label_n({ n: i + 1 })}</Field.Label
                >
                <Input
                  bind:value={row.label}
                  placeholder={m.orders_alt_measure_label()}
                  maxlength={ALTERATION_LIMITS.measurementLabelMax}
                  class="h-12"
                />
              </Field.Root>
              <Field.Root class="w-32">
                <Field.Label class="sr-only"
                  >{m.orders_alt_measure_value_n({ n: i + 1 })}</Field.Label
                >
                <Input
                  bind:value={row.value}
                  placeholder={m.orders_alt_measure_value()}
                  maxlength={ALTERATION_LIMITS.measurementValueMax}
                  class="h-12"
                />
              </Field.Root>
              <IconButton
                icon="trash"
                size="touch"
                label={m.orders_alt_measure_remove_n({ n: i + 1 })}
                variant="ghost"
                onclick={() => (rows = rows.filter((_, j) => j !== i))}
              />
            </div>
          {/each}
          {#if rows.length < ALTERATION_LIMITS.maxMeasurements}
            <Button
              variant="ghost"
              size="touch"
              class="self-start"
              onclick={() => (rows = [...rows, { label: '', value: '' }])}
              ><Icon name="plus" size={20} />{m.orders_alt_measure_add()}</Button
            >
          {/if}
        </fieldset>

        <Field.Root>
          <Field.Label>{m.orders_alt_field_notes()}</Field.Label>
          <Textarea bind:value={notes} maxlength={ALTERATION_LIMITS.notesMax} rows={2} />
        </Field.Root>

        <div class="grid gap-4 sm:grid-cols-2">
          <Field.Root>
            <Field.Label>{m.orders_alt_field_tailor()}</Field.Label>
            <Select bind:value={tailor} options={tailorOptions} class="h-12" />
          </Field.Root>
          <Field.Root required invalid={touched && dateInvalid}>
            <Field.Label>{m.orders_alt_field_due()}</Field.Label>
            <Input
              type="date"
              bind:value={dueDate}
              min={minDate}
              class="h-12"
              data-alteration-due
            />
            {#if touched && dateInvalid}<Field.Error>{m.orders_alt_err_due()}</Field.Error>{/if}
          </Field.Root>
        </div>
        {#if tailor === 'external'}
          <Field.Root required invalid={touched && tailorInvalid}>
            <Field.Label>{m.orders_alt_field_tailor_name()}</Field.Label>
            <Input
              bind:value={tailorName}
              maxlength={ALTERATION_LIMITS.tailorNameMax}
              class="h-12"
            />
            {#if touched && tailorInvalid}<Field.Error>{m.orders_alt_err_tailor_name()}</Field.Error
              >{/if}
          </Field.Root>
        {/if}

        <Field.Root>
          <Field.Label>{m.orders_alt_field_charge()}</Field.Label>
          <Select bind:value={charge} options={chargeOptions} class="h-12" />
          {#if charge.startsWith('separate:')}
            <Field.Description>{m.orders_alt_charge_separate_hint()}</Field.Description>
          {:else if serviceItems.length === 0}
            <Field.Description>{m.orders_alt_charge_hint()}</Field.Description>
          {/if}
        </Field.Root>

        <div class="flex flex-col gap-3">
          <Field.Root orientation="horizontal" disabled={!order.customerId}>
            <Checkbox bind:checked={notify} disabled={!order.customerId} />
            <Field.Label>{m.orders_alt_notify()}</Field.Label>
            {#if !order.customerId}
              <Field.Description class="basis-full"
                >{m.orders_alt_notify_no_customer()}</Field.Description
              >
            {/if}
          </Field.Root>
          {#if order.customerId && notify}
            <Field.Root class="sm:w-56">
              <Field.Label>{m.orders_alt_notify_language()}</Field.Label>
              <Select
                value={locale}
                options={languageOptions}
                onValueChange={(v) => (locale = v as (typeof NOTIFY_LANGUAGES)[number])}
                class="h-12"
              />
            </Field.Root>
          {/if}
        </div>

        {#if error}<Alert tone="destructive" role="alert">{error}</Alert>{/if}
        <Dialog.Footer>
          <Button variant="outline" size="touch" onclick={() => (open = false)}
            >{m.common_cancel()}</Button
          >
          <Button
            type="submit"
            size="touch"
            loading={busy}
            disabled={offlineState.active}
            data-alteration-submit>{m.orders_alt_submit()}</Button
          >
        </Dialog.Footer>
      </form>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<!-- Off screen: what Print sends to the browser printer. -->
<div
  aria-hidden="true"
  class="pointer-events-none fixed top-0 left-[-200vw] w-[72mm] bg-background p-2"
>
  {#if created}<AlterationSlip ticket={created} {businessName} bind:ref={slipRef} />{/if}
</div>
