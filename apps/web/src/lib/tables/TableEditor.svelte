<script lang="ts">
  import { ApiError, toPresentedError, type TableInput, type TableView } from '@ocopus/client-core';
  import { TABLE_LIMITS, TABLE_SHAPES, TURN_TIMES } from '@ocopus/domain/browser';
  import {
    Button,
    ConfirmDialog,
    Field,
    IconButton,
    Input,
    QuantityStepper,
    SegmentedControl,
    Select,
    Switch,
    cn,
  } from '@ocopus/ui';

  /**
   * The table editor (TBL-FR-10, -12, -14; brief §4.5): one form for add and
   * edit, on a copy that only commits on Save. Number and name are required;
   * seats 1–50; shape, section, booking rules and turn time. A duplicate
   * number shows the server's message on the field. Delete is for owners and
   * disabled while the table is occupied.
   */
  interface Props {
    /** The table being edited, or null to add one. */
    table: TableView | null;
    /** Defaults for a new table (TBL-FR-12). */
    defaults: { number: string; section: string; x: number; y: number };
    sections: readonly string[];
    canDelete: boolean;
    busy: boolean;
    onSave: (input: TableInput) => Promise<unknown>;
    onDelete: (() => Promise<unknown>) | null;
    onClose: () => void;
  }

  let { table, defaults, sections, canDelete, busy, onSave, onDelete, onClose }: Props = $props();

  type Draft = {
    number: string;
    name: string;
    capacity: number;
    shape: (typeof TABLE_SHAPES)[number];
    section: string;
    reservable: boolean;
    turn: string;
    minParty: string;
    maxParty: string;
  };
  const fromTable = (t: TableView | null): Draft => ({
    number: t?.number ?? defaults.number,
    name: t?.name ?? defaults.number,
    capacity: t?.capacity ?? 4,
    shape: (t?.shape as Draft['shape']) ?? 'square',
    section: t
      ? t.section === 'Floor'
        ? ''
        : t.section
      : defaults.section === 'Floor'
        ? ''
        : defaults.section,
    reservable: t?.reservable ?? true,
    turn: String(t?.turnMin ?? 90),
    minParty: t?.minParty ? String(t.minParty) : '',
    maxParty: t?.maxParty ? String(t.maxParty) : '',
  });
  let draft = $state<Draft>(fromTable(null));
  let key = $state<string | null>('');
  $effect(() => {
    const k = table?.id ?? null;
    if (k !== key) {
      key = k;
      draft = fromTable(table);
      errors = {};
      nameTouched = false;
    }
  });

  let errors = $state<Partial<Record<'number' | 'name' | 'form', string>>>({});
  let nameTouched = $state(false);
  let confirmDelete = $state(false);
  let rules = $state(false);
  const numberChanged = $derived(!!table && draft.number.trim() !== table.number);

  function validate(): boolean {
    const e: typeof errors = {};
    if (!draft.number.trim()) e.number = 'Enter a table number.';
    if (!draft.name.trim()) e.name = 'Enter a name guests and staff see.';
    errors = e;
    return Object.keys(e).length === 0;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!validate()) return;
    try {
      await onSave({
        tableNumber: draft.number,
        displayName: draft.name,
        capacity: draft.capacity,
        shape: draft.shape,
        section: draft.section,
        x: table?.x ?? defaults.x,
        y: table?.y ?? defaults.y,
        turnMin: Number(draft.turn) || null,
        reservable: draft.reservable,
        minParty: Number(draft.minParty) || null,
        maxParty: Number(draft.maxParty) || null,
      });
    } catch (failure) {
      const message = toPresentedError(failure).message;
      if (failure instanceof ApiError && (failure.status === 409 || /number/i.test(message)))
        errors = { number: message };
      else errors = { form: message };
    }
  }
</script>

<form
  class="flex h-full min-h-0 flex-col"
  onsubmit={save}
  novalidate
  aria-label={table ? `Edit ${table.name}` : 'Add a table'}
>
  <header class="flex items-start justify-between gap-3 border-b px-5 pt-5 pb-4">
    <div class="flex flex-col gap-0.5">
      <h2 class="text-[1.25rem] leading-7 font-semibold text-foreground">
        {table ? `Edit ${table.name}` : 'New table'}
      </h2>
      <p class="text-[0.8125rem] text-muted-foreground">
        {table
          ? 'Changes save when you press Save.'
          : 'It appears in a free spot; drag it into place.'}
      </p>
    </div>
    <IconButton label="Close" icon="close" onclick={onClose} />
  </header>
  <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-5 py-5">
    <div class="grid grid-cols-2 gap-3">
      <Field.Root>
        <Field.Label>Number</Field.Label>
        <Input
          bind:value={draft.number}
          autocomplete="off"
          maxlength={20}
          aria-invalid={errors.number ? 'true' : undefined}
          oninput={() => {
            if (!nameTouched && !table) draft.name = draft.number;
          }}
        />
        {#if errors.number}<Field.Error>{errors.number}</Field.Error>{/if}
      </Field.Root>
      <Field.Root>
        <Field.Label>Name</Field.Label>
        <Input
          bind:value={draft.name}
          autocomplete="off"
          maxlength={120}
          aria-invalid={errors.name ? 'true' : undefined}
          oninput={() => (nameTouched = true)}
        />
        {#if errors.name}<Field.Error>{errors.name}</Field.Error>{/if}
      </Field.Root>
    </div>
    {#if numberChanged && table?.qr}
      <p
        class="rounded-xl bg-warning-soft px-3 py-2.5 text-[0.8125rem] text-warning-soft-foreground"
        role="note"
      >
        Printed QR codes show the table number in their link. They keep working, but reprint them so
        guests see {draft.number.trim() || 'the new number'}.
      </p>
    {/if}
    <Field.Root>
      <Field.Label>Seats</Field.Label>
      <QuantityStepper
        label="Seats"
        value={draft.capacity}
        min={TABLE_LIMITS.capacityMin}
        max={TABLE_LIMITS.capacityMax}
        size="touch"
        onValueChange={(v) => (draft.capacity = v)}
      />
    </Field.Root>
    <Field.Root>
      <Field.Label>Shape</Field.Label>
      <SegmentedControl
        aria-label="Shape"
        block
        size="touch"
        value={draft.shape}
        onValueChange={(v) => (draft.shape = v as Draft['shape'])}
        options={[
          { value: 'square', label: 'Square' },
          { value: 'round', label: 'Round' },
          { value: 'rectangle', label: 'Long' },
          { value: 'oval', label: 'Oval' },
        ]}
      />
    </Field.Root>
    <Field.Root>
      <Field.Label>Section</Field.Label>
      <Input
        bind:value={draft.section}
        placeholder="Main hall, Patio…"
        autocomplete="off"
        maxlength={40}
      />
      {#if sections.length}
        <div class="flex flex-wrap gap-1.5 pt-1">
          {#each sections.filter((s) => s !== 'Floor') as s (s)}
            <Button
              type="button"
              size="sm"
              variant={draft.section === s ? 'secondary' : 'ghost'}
              class={cn('h-8 rounded-full px-3 text-[0.8125rem]')}
              onclick={() => (draft.section = s)}>{s}</Button
            >
          {/each}
        </div>
      {/if}
    </Field.Root>
    <Field.Root>
      <Field.Label>Turn time</Field.Label>
      <Select
        bind:value={draft.turn}
        options={TURN_TIMES.map((m) => ({
          value: String(m),
          label: m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`,
        }))}
      />
      <Field.Description
        >How long a party usually stays. The seated tile warns after this.</Field.Description
      >
    </Field.Root>
    <div class="flex flex-col gap-3 border-t pt-4">
      <Button
        type="button"
        variant="ghost"
        class="-ml-3 self-start"
        aria-expanded={rules}
        onclick={() => (rules = !rules)}
      >
        Booking rules
      </Button>
      {#if rules}
        <Field.Root orientation="horizontal" class="items-center justify-between">
          <Field.Label>Take bookings</Field.Label>
          <Switch bind:checked={draft.reservable} />
        </Field.Root>
        <div class="grid grid-cols-2 gap-3">
          <Field.Root>
            <Field.Label>Smallest party</Field.Label>
            <Input
              type="number"
              inputmode="numeric"
              min={1}
              max={50}
              bind:value={draft.minParty}
              placeholder="Any"
            />
          </Field.Root>
          <Field.Root>
            <Field.Label>Largest party</Field.Label>
            <Input
              type="number"
              inputmode="numeric"
              min={1}
              max={50}
              bind:value={draft.maxParty}
              placeholder="Any"
            />
          </Field.Root>
        </div>
      {/if}
    </div>
    {#if errors.form}<p role="alert" class="text-[0.8125rem] text-destructive">
        {errors.form}
      </p>{/if}
  </div>
  <footer class="flex items-center gap-2 border-t px-5 py-4">
    {#if table && canDelete && onDelete}
      <Button
        type="button"
        variant="ghost"
        class="text-destructive"
        disabled={busy || table.status === 'occupied'}
        title={table.status === 'occupied' ? 'Free the table first' : undefined}
        onclick={() => (confirmDelete = true)}>Delete</Button
      >
    {/if}
    <span class="flex-1"></span>
    <Button type="button" variant="outline" size="touch" onclick={onClose}>Cancel</Button>
    <Button type="submit" size="touch" disabled={busy} aria-busy={busy}
      >{busy ? 'Saving…' : table ? 'Save' : 'Add table'}</Button
    >
  </footer>
</form>

{#if table && onDelete}
  <ConfirmDialog
    bind:open={confirmDelete}
    title="Delete {table.name}?"
    description="It leaves the floor plan and its QR code stops working. Past orders keep their table name."
    confirmLabel="Delete table"
    tone="destructive"
    {busy}
    onConfirm={async () => {
      try {
        await onDelete?.();
        confirmDelete = false;
      } catch (failure) {
        errors = { form: toPresentedError(failure).message };
        confirmDelete = false;
      }
    }}
  />
{/if}
