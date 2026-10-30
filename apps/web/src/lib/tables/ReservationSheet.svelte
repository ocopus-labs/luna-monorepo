<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    confirmReservation,
    createReservation,
    suitableTables,
    updateReservation,
    type ReservationView,
    type TableView,
  } from '@ocopus/client-core';
  import { RESERVATION_DURATIONS, TABLE_LIMITS } from '@ocopus/domain/browser';
  import {
    Button,
    Checkbox,
    Field,
    Input,
    OptionGroup,
    QuantityStepper,
    Select,
    Sheet,
    Switch,
    Textarea,
    cn,
    toast,
  } from '@ocopus/ui';
  import GuestPrivacyLine from '$lib/store/GuestPrivacyLine.svelte';
  import { isTableConflict, writeMessage } from './errors';
  import type { TablesWorkspace } from './workspace';

  /**
   * New / edit booking (TBL-FR-25, -26; brief §5.4). One schema for both:
   * name required, phone +91 (E.164), email optional, business-zone date and
   * time, party 1–50, duration, an optional suitable table and notes ≤ 500.
   * A 409 overlap shows the server's text on the Table field. New bookings
   * are confirmed on save unless "Confirm now" is off (D7). The form clears
   * on close and is never stored (TBL-FR-40).
   */
  interface Props {
    open: boolean;
    w: TablesWorkspace;
    tables: readonly TableView[];
    editing: ReservationView | null;
    /** Prefill from the timeline (table + time) or the rail. */
    prefill?: { date?: string; time?: string; tableId?: string | null } | null;
    onSaved: () => void;
  }

  let { open = $bindable(false), w, tables, editing, prefill = null, onSaved }: Props = $props();

  type Draft = {
    name: string;
    phone: string;
    email: string;
    showEmail: boolean;
    date: string;
    time: string;
    party: number;
    duration: string;
    tableId: string;
    notes: string;
    confirmNow: boolean;
  };
  const blank = (): Draft => {
    const e = editing;
    return {
      name: e?.name ?? '',
      phone: e?.phone?.replace(/^\+91/, '') ?? '',
      email: e?.email ?? '',
      showEmail: !!e?.email || !!e?.emailMasked,
      date: e?.date ?? prefill?.date ?? w.today(),
      time: e?.time ?? prefill?.time ?? '',
      party: e?.partySize ?? 2,
      duration: String(e?.durationMin ?? 90),
      tableId: e?.tableId ?? prefill?.tableId ?? '',
      notes: e?.notes ?? '',
      confirmNow: true,
    };
  };
  let d = $state<Draft>(blank());
  let errors = $state<
    Partial<
      Record<
        'name' | 'phone' | 'email' | 'date' | 'time' | 'party' | 'table' | 'notes' | 'form',
        string
      >
    >
  >({});
  let busy = $state(false);
  let showAll = $state(false);

  $effect(() => {
    if (open) {
      d = blank();
      errors = {};
      showAll = false;
    }
  });

  const fits = $derived(suitableTables(tables, d.party, 'book'));
  const choices = $derived(
    showAll ? fits.filter((f) => f.reason !== 'out') : fits.filter((f) => f.fits),
  );
  const PARTY = ['1', '2', '3', '4', '5', '6', '7', '8'];

  function e164(raw: string): string | null {
    const digits = raw.replace(/[^\d]/g, '');
    if (!digits) return null;
    if (/^[6-9]\d{9}$/.test(digits)) return `+91${digits}`;
    if (/^91[6-9]\d{9}$/.test(digits)) return `+${digits}`;
    return 'invalid';
  }

  function validate(): boolean {
    const e: typeof errors = {};
    if (!d.name.trim()) e.name = m.tables_res_enter_guest_name();
    if (e164(d.phone) === 'invalid') e.phone = m.tables_enter_mobile();
    if (d.showEmail && d.email.trim() && !/^\S+@\S+\.\S+$/.test(d.email.trim()))
      e.email = m.tables_res_enter_email();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) e.date = m.tables_res_pick_date();
    else if (!editing && d.date < w.today()) e.date = m.tables_res_pick_future_date();
    if (!/^\d{2}:\d{2}$/.test(d.time)) e.time = m.tables_res_pick_time();
    if (d.party < TABLE_LIMITS.partySizeMin || d.party > TABLE_LIMITS.partySizeMax)
      e.party = m.tables_res_party_range();
    if (d.notes.length > TABLE_LIMITS.notesMax)
      e.notes = m.tables_res_notes_max({ max: String(TABLE_LIMITS.notesMax) });
    errors = e;
    return Object.keys(e).length === 0;
  }

  /*
   * STAFF read a booking's phone as `•••• 3210` only (CX13): editing, the
   * field starts empty and a blank keeps the stored number (and email);
   * typing a new one replaces it.
   */
  const keptPhone = $derived(
    editing && !editing.phone && editing.phoneMasked ? editing.phoneMasked : null,
  );
  const keptEmail = $derived(
    editing && !editing.email && editing.emailMasked ? editing.emailMasked : null,
  );

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!validate() || busy) return;
    busy = true;
    const phone = e164(d.phone);
    const input = {
      customerName: d.name,
      customerPhone: phone && phone !== 'invalid' ? phone : keptPhone ? undefined : null,
      customerEmail:
        d.showEmail && d.email.trim()
          ? d.email
          : keptEmail
            ? undefined
            : d.showEmail
              ? d.email
              : null,
      reservationDate: d.date,
      reservationTime: d.time,
      partySize: d.party,
      duration: Number(d.duration) || null,
      tableId: d.tableId || null,
      notes: d.notes,
    };
    try {
      if (editing) {
        await updateReservation(w.client, w.page.businessId, editing.id, input);
        toast.success(m.tables_res_saved({ name: d.name.trim() }));
      } else {
        const created = await createReservation(w.client, w.page.businessId, input);
        if (created && d.confirmNow)
          await confirmReservation(w.client, w.page.businessId, created.id);
        toast.success(m.tables_res_booked({ name: d.name.trim(), time: d.time }), {
          description: d.confirmNow ? m.tables_res_confirmed() : m.tables_res_pending_hint(),
        });
      }
      open = false;
      onSaved();
    } catch (failure) {
      const message = writeMessage(failure);
      if (isTableConflict(failure)) errors = { table: message };
      else errors = { form: message };
      onSaved();
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(30rem,100%)] flex-col gap-0 p-0">
    <form class="flex h-full min-h-0 flex-col" onsubmit={save} novalidate>
      <Sheet.Header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title>{editing ? m.tables_res_edit() : m.tables_new_booking()}</Sheet.Title>
        <Sheet.Description
          >{m.tables_res_times_in({
            zone: w.page.timezone === 'Asia/Kolkata' ? 'IST' : w.page.timezone,
          })}</Sheet.Description
        >
      </Sheet.Header>
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <Field.Root>
          <Field.Label>{m.tables_res_guest_name()}</Field.Label>
          <Input
            bind:value={d.name}
            autocomplete="off"
            maxlength={120}
            aria-invalid={errors.name ? 'true' : undefined}
          />
          {#if errors.name}<Field.Error>{errors.name}</Field.Error>{/if}
        </Field.Root>
        <Field.Root>
          <Field.Label
            >{m.common_phone()}
            <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
            ></Field.Label
          >
          <div class="flex items-center gap-2">
            <span
              class="flex h-11 items-center rounded-lg bg-muted px-3 text-sm text-muted-foreground tabular-nums"
              >+91</span
            >
            <Input
              bind:value={d.phone}
              type="tel"
              inputmode="tel"
              autocomplete="off"
              placeholder="98765 43210"
              aria-invalid={errors.phone ? 'true' : undefined}
            />
          </div>
          {#if keptPhone}
            <Field.Description>{m.tables_res_phone_keep({ masked: keptPhone })}</Field.Description>
          {/if}
          {#if errors.phone}<Field.Error>{errors.phone}</Field.Error>{/if}
        </Field.Root>
        {#if d.showEmail}
          <Field.Root>
            <Field.Label>{m.auth_email()}</Field.Label>
            <Input
              bind:value={d.email}
              type="email"
              autocomplete="off"
              aria-invalid={errors.email ? 'true' : undefined}
            />
            {#if keptEmail}
              <Field.Description>{m.tables_res_email_keep({ masked: keptEmail })}</Field.Description
              >
            {/if}
            {#if errors.email}<Field.Error>{errors.email}</Field.Error>{/if}
          </Field.Root>
        {:else}
          <Button
            type="button"
            variant="ghost"
            class="-mt-2 -ml-3 self-start text-primary"
            onclick={() => (d.showEmail = true)}>{m.tables_res_add_email()}</Button
          >
        {/if}
        <GuestPrivacyLine
          restaurantName={w.page.businessName}
          slug={w.page.slug}
          surface="reservation"
          audience="staff"
        />
        <div class="grid grid-cols-2 gap-3">
          <Field.Root>
            <Field.Label>{m.ui_date_label()}</Field.Label>
            <Input
              type="date"
              bind:value={d.date}
              min={editing ? undefined : w.today()}
              aria-invalid={errors.date ? 'true' : undefined}
            />
            {#if errors.date}<Field.Error>{errors.date}</Field.Error>{/if}
          </Field.Root>
          <Field.Root>
            <Field.Label>{m.tables_res_time()}</Field.Label>
            <Input
              type="time"
              step={900}
              bind:value={d.time}
              aria-invalid={errors.time ? 'true' : undefined}
            />
            {#if errors.time}<Field.Error>{errors.time}</Field.Error>{/if}
          </Field.Root>
        </div>
        <Field.Root>
          <Field.Label>{m.tables_party()}</Field.Label>
          <div class="flex flex-wrap items-center gap-3">
            <OptionGroup
              mode="single"
              aria-label={m.tables_party_size()}
              size="round"
              value={d.party <= 8 ? String(d.party) : ''}
              options={PARTY.map((p) => ({ value: p, label: p }))}
              onChange={(v: string) => (d.party = Number(v))}
            />
            {#if d.party > 8 || d.party === 0}
              <QuantityStepper
                label={m.tables_guests()}
                value={d.party}
                min={1}
                max={50}
                onValueChange={(v) => (d.party = v)}
              />
            {:else}
              <Button type="button" variant="ghost" size="sm" onclick={() => (d.party = 9)}
                >{m.common_more()}</Button
              >
            {/if}
          </div>
          {#if errors.party}<Field.Error>{errors.party}</Field.Error>{/if}
        </Field.Root>
        <Field.Root>
          <Field.Label>{m.tables_res_duration()}</Field.Label>
          <Select
            bind:value={d.duration}
            options={RESERVATION_DURATIONS.map((t) => ({
              value: String(t),
              label:
                t % 60
                  ? m.tables_hours_minutes({
                      hours: String(Math.floor(t / 60)),
                      minutes: String(t % 60),
                    })
                  : m.tables_hours({ hours: String(t / 60) }),
            }))}
          />
        </Field.Root>
        <fieldset class="flex flex-col gap-2.5">
          <legend class="mb-1 text-sm font-medium text-foreground"
            >{m.tables_res_table()}
            <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
            ></legend
          >
          <div class="flex flex-wrap gap-2" role="radiogroup" aria-label={m.tables_res_table()}>
            <Button
              type="button"
              variant={d.tableId === '' ? 'secondary' : 'outline'}
              class={cn('h-12 rounded-xl', d.tableId === '' && 'ring-2 ring-primary/40')}
              aria-pressed={d.tableId === ''}
              onclick={() => (d.tableId = '')}>{m.tables_res_any_table()}</Button
            >
            {#each choices as f (f.table.id)}
              <Button
                type="button"
                variant={d.tableId === f.table.id ? 'secondary' : 'outline'}
                class={cn(
                  'h-12 flex-col items-start gap-0 rounded-xl px-3 leading-tight',
                  d.tableId === f.table.id && 'ring-2 ring-primary/40',
                  !f.fits && 'opacity-60',
                )}
                aria-pressed={d.tableId === f.table.id}
                onclick={() => (d.tableId = f.table.id)}
              >
                <span class="text-[0.875rem] font-semibold">{f.table.name}</span>
                <span class="text-[0.75rem] font-normal text-muted-foreground"
                  >{m.tables_desc_seats({ capacity: String(f.table.capacity) })}</span
                >
              </Button>
            {/each}
          </div>
          {#if choices.length === 0}<p class="text-[0.8125rem] text-muted-foreground">
              {m.tables_res_no_fit_hint({ count: String(d.party) })}
            </p>{/if}
          {#if errors.table}<p role="alert" class="text-[0.8125rem] text-destructive">
              {errors.table}
            </p>{/if}
          <Field.Root orientation="horizontal" class="items-center justify-between pt-1">
            <Field.Label class="font-normal">{m.tables_show_all()}</Field.Label>
            <Switch bind:checked={showAll} />
          </Field.Root>
        </fieldset>
        <Field.Root>
          <Field.Label
            >{m.tables_res_notes()}
            <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
            ></Field.Label
          >
          <Textarea
            bind:value={d.notes}
            rows={3}
            maxlength={TABLE_LIMITS.notesMax}
            placeholder={m.tables_res_notes_placeholder()}
            aria-invalid={errors.notes ? 'true' : undefined}
          />
          <Field.Description>{d.notes.length}/{TABLE_LIMITS.notesMax}</Field.Description>
          {#if errors.notes}<Field.Error>{errors.notes}</Field.Error>{/if}
        </Field.Root>
        {#if !editing}
          <Field.Root orientation="horizontal" class="items-center">
            <Checkbox bind:checked={d.confirmNow} />
            <Field.Label class="font-normal">{m.tables_res_confirm_now()}</Field.Label>
          </Field.Root>
        {/if}
        {#if errors.form}<p role="alert" class="text-[0.8125rem] text-destructive">
            {errors.form}
          </p>{/if}
      </div>
      <div class="flex gap-2 border-t px-6 py-4">
        <Button
          type="button"
          variant="outline"
          size="touch"
          class="flex-1"
          onclick={() => (open = false)}>{m.common_cancel()}</Button
        >
        <Button type="submit" size="touch" class="flex-1" disabled={busy} aria-busy={busy}
          >{busy ? m.common_saving() : m.tables_res_save()}</Button
        >
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
