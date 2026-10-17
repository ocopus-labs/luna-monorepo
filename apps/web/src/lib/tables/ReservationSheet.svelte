<script lang="ts">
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
  import GuestNotice from '$lib/store/GuestNotice.svelte';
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
      showEmail: !!e?.email,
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
    if (!d.name.trim()) e.name = 'Enter the guest’s name.';
    if (e164(d.phone) === 'invalid') e.phone = 'Enter a 10-digit mobile number.';
    if (d.showEmail && d.email.trim() && !/^\S+@\S+\.\S+$/.test(d.email.trim()))
      e.email = 'Enter a valid email.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) e.date = 'Pick a date.';
    else if (!editing && d.date < w.today()) e.date = 'Pick today or a later date.';
    if (!/^\d{2}:\d{2}$/.test(d.time)) e.time = 'Pick a time.';
    if (d.party < TABLE_LIMITS.partySizeMin || d.party > TABLE_LIMITS.partySizeMax)
      e.party = 'Party size is 1 to 50.';
    if (d.notes.length > TABLE_LIMITS.notesMax)
      e.notes = `Notes are up to ${TABLE_LIMITS.notesMax} characters.`;
    errors = e;
    return Object.keys(e).length === 0;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!validate() || busy) return;
    busy = true;
    const phone = e164(d.phone);
    const input = {
      customerName: d.name,
      customerPhone: phone && phone !== 'invalid' ? phone : null,
      customerEmail: d.showEmail ? d.email : null,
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
        toast.success(`Booking for ${d.name.trim()} saved`);
      } else {
        const created = await createReservation(w.client, w.page.businessId, input);
        if (created && d.confirmNow)
          await confirmReservation(w.client, w.page.businessId, created.id);
        toast.success(`${d.name.trim()} booked for ${d.time}`, {
          description: d.confirmNow ? 'Confirmed.' : 'Pending: confirm it when the guest replies.',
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
        <Sheet.Title>{editing ? 'Edit booking' : 'New booking'}</Sheet.Title>
        <Sheet.Description
          >Times are {w.page.timezone === 'Asia/Kolkata'
            ? 'IST'
            : w.page.timezone}.</Sheet.Description
        >
      </Sheet.Header>
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <Field.Root>
          <Field.Label>Guest name</Field.Label>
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
            >Phone <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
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
          {#if errors.phone}<Field.Error>{errors.phone}</Field.Error>{/if}
        </Field.Root>
        {#if d.showEmail}
          <Field.Root>
            <Field.Label>Email</Field.Label>
            <Input
              bind:value={d.email}
              type="email"
              autocomplete="off"
              aria-invalid={errors.email ? 'true' : undefined}
            />
            {#if errors.email}<Field.Error>{errors.email}</Field.Error>{/if}
          </Field.Root>
        {:else}
          <Button
            type="button"
            variant="ghost"
            class="-mt-2 -ml-3 self-start text-primary"
            onclick={() => (d.showEmail = true)}>Add email</Button
          >
        {/if}
        <GuestNotice
          restaurantName={w.page.businessName}
          slug={w.page.slug}
          surface="reservation"
          audience="staff"
        />
        <div class="grid grid-cols-2 gap-3">
          <Field.Root>
            <Field.Label>Date</Field.Label>
            <Input
              type="date"
              bind:value={d.date}
              min={editing ? undefined : w.today()}
              aria-invalid={errors.date ? 'true' : undefined}
            />
            {#if errors.date}<Field.Error>{errors.date}</Field.Error>{/if}
          </Field.Root>
          <Field.Root>
            <Field.Label>Time</Field.Label>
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
          <Field.Label>Party</Field.Label>
          <div class="flex flex-wrap items-center gap-3">
            <OptionGroup
              mode="single"
              aria-label="Party size"
              size="round"
              value={d.party <= 8 ? String(d.party) : ''}
              options={PARTY.map((p) => ({ value: p, label: p }))}
              onChange={(v: string) => (d.party = Number(v))}
            />
            {#if d.party > 8 || d.party === 0}
              <QuantityStepper
                label="Guests"
                value={d.party}
                min={1}
                max={50}
                onValueChange={(v) => (d.party = v)}
              />
            {:else}
              <Button type="button" variant="ghost" size="sm" onclick={() => (d.party = 9)}
                >More</Button
              >
            {/if}
          </div>
          {#if errors.party}<Field.Error>{errors.party}</Field.Error>{/if}
        </Field.Root>
        <Field.Root>
          <Field.Label>Duration</Field.Label>
          <Select
            bind:value={d.duration}
            options={RESERVATION_DURATIONS.map((m) => ({
              value: String(m),
              label: m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`,
            }))}
          />
        </Field.Root>
        <fieldset class="flex flex-col gap-2.5">
          <legend class="mb-1 text-sm font-medium text-foreground"
            >Table <span class="font-normal text-muted-foreground">(optional)</span></legend
          >
          <div class="flex flex-wrap gap-2" role="radiogroup" aria-label="Table">
            <Button
              type="button"
              variant={d.tableId === '' ? 'secondary' : 'outline'}
              class={cn('h-12 rounded-xl', d.tableId === '' && 'ring-2 ring-primary/40')}
              aria-pressed={d.tableId === ''}
              onclick={() => (d.tableId = '')}>Any table</Button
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
                  >{f.table.capacity} seats</span
                >
              </Button>
            {/each}
          </div>
          {#if choices.length === 0}<p class="text-[0.8125rem] text-muted-foreground">
              No table fits {d.party}. Turn on "Show all tables" to pick one anyway.
            </p>{/if}
          {#if errors.table}<p role="alert" class="text-[0.8125rem] text-destructive">
              {errors.table}
            </p>{/if}
          <Field.Root orientation="horizontal" class="items-center justify-between pt-1">
            <Field.Label class="font-normal">Show all tables</Field.Label>
            <Switch bind:checked={showAll} />
          </Field.Root>
        </fieldset>
        <Field.Root>
          <Field.Label
            >Notes <span class="font-normal text-muted-foreground">(optional)</span></Field.Label
          >
          <Textarea
            bind:value={d.notes}
            rows={3}
            maxlength={TABLE_LIMITS.notesMax}
            placeholder="Window seat, birthday, allergies…"
            aria-invalid={errors.notes ? 'true' : undefined}
          />
          <Field.Description>{d.notes.length}/{TABLE_LIMITS.notesMax}</Field.Description>
          {#if errors.notes}<Field.Error>{errors.notes}</Field.Error>{/if}
        </Field.Root>
        {#if !editing}
          <Field.Root orientation="horizontal" class="items-center">
            <Checkbox bind:checked={d.confirmNow} />
            <Field.Label class="font-normal">Confirm now</Field.Label>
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
          onclick={() => (open = false)}>Cancel</Button
        >
        <Button type="submit" size="touch" class="flex-1" disabled={busy} aria-busy={busy}
          >{busy ? 'Saving…' : 'Save booking'}</Button
        >
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
