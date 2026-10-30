<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { addToWaitlist } from '@ocopus/client-core';
  import { TABLE_LIMITS } from '@ocopus/domain/browser';
  import { Button, Field, Input, OptionGroup, QuantityStepper, cn, toast } from '@ocopus/ui';
  import GuestPrivacyLine from '$lib/store/GuestPrivacyLine.svelte';
  import { writeMessage } from './errors';
  import type { TablesWorkspace } from './workspace';

  /**
   * Add a walk-in party to the waitlist (TBL-FR-34; brief §6.1): party chips
   * 1–8 and More, name (required), phone (+91, optional) and a note. Enter
   * adds; the toast gives the position; the form clears and Name refocuses.
   * `band` lays it out as one row (≥ 1024), otherwise stacked for a sheet.
   */
  interface Props {
    w: TablesWorkspace;
    layout?: 'band' | 'stack';
    disabled?: boolean;
    onAdded?: () => void;
  }
  let { w, layout = 'stack', disabled = false, onAdded }: Props = $props();

  let party = $state(2);
  let name = $state('');
  let phone = $state('');
  let notes = $state('');
  let busy = $state(false);
  let errors = $state<Partial<Record<'name' | 'phone' | 'form', string>>>({});
  let nameEl = $state<HTMLInputElement | null>(null);
  const PARTY = ['1', '2', '3', '4', '5', '6', '7', '8'];

  export function focus() {
    nameEl?.focus();
  }

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (busy) return;
    const e: typeof errors = {};
    if (!name.trim()) e.name = m.tables_enter_name();
    const digits = phone.replace(/[^\d]/g, '');
    const e164 = !digits
      ? null
      : /^[6-9]\d{9}$/.test(digits)
        ? `+91${digits}`
        : /^91[6-9]\d{9}$/.test(digits)
          ? `+${digits}`
          : 'invalid';
    if (e164 === 'invalid') e.phone = m.tables_enter_mobile();
    errors = e;
    if (Object.keys(e).length) return;
    busy = true;
    try {
      const entry = await addToWaitlist(w.client, w.page.businessId, {
        name,
        phone: e164,
        partySize: party,
        notes: notes.slice(0, TABLE_LIMITS.notesMax),
      });
      toast.success(m.tables_party_added({ name: name.trim() }), {
        description: entry?.position
          ? m.tables_party_position({ position: String(entry.position) })
          : undefined,
      });
      name = '';
      phone = '';
      notes = '';
      party = 2;
      onAdded?.();
      nameEl?.focus();
    } catch (failure) {
      errors = { form: writeMessage(failure) };
    } finally {
      busy = false;
    }
  }
</script>

<form
  class={cn(layout === 'band' ? 'flex flex-wrap items-end gap-x-4 gap-y-3' : 'flex flex-col gap-5')}
  onsubmit={add}
  novalidate
  aria-label={m.tables_add_party()}
>
  <Field.Root class={layout === 'band' ? 'shrink-0' : ''}>
    <Field.Label>{m.tables_party()}</Field.Label>
    <div class="flex items-center gap-2">
      <OptionGroup
        mode="single"
        aria-label={m.tables_party_size()}
        size="round"
        value={party <= 8 ? String(party) : ''}
        options={PARTY.map((p) => ({ value: p, label: p }))}
        onChange={(v: string) => (party = Number(v))}
      />
      {#if party > 8}
        <QuantityStepper
          label={m.tables_guests()}
          value={party}
          min={1}
          max={50}
          onValueChange={(v) => (party = v)}
        />
      {:else}
        <Button type="button" variant="ghost" class="h-11" onclick={() => (party = 9)}>8+</Button>
      {/if}
    </div>
  </Field.Root>
  <Field.Root class={layout === 'band' ? 'w-52' : ''}>
    <Field.Label>{m.common_name()}</Field.Label>
    <Input
      bind:ref={nameEl}
      bind:value={name}
      autocomplete="off"
      maxlength={120}
      aria-invalid={errors.name ? 'true' : undefined}
      {disabled}
    />
    {#if errors.name}<Field.Error>{errors.name}</Field.Error>{/if}
  </Field.Root>
  <Field.Root class={layout === 'band' ? 'w-48' : ''}>
    <Field.Label
      >{m.common_phone()}
      <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
      ></Field.Label
    >
    <div class="flex items-center gap-2">
      <span
        class="flex h-11 items-center rounded-lg bg-muted px-2.5 text-sm text-muted-foreground tabular-nums"
        >+91</span
      >
      <Input
        bind:value={phone}
        type="tel"
        inputmode="tel"
        autocomplete="off"
        aria-invalid={errors.phone ? 'true' : undefined}
        {disabled}
      />
    </div>
    {#if errors.phone}<Field.Error>{errors.phone}</Field.Error>{/if}
  </Field.Root>
  <Field.Root class={layout === 'band' ? 'min-w-40 flex-1' : ''}>
    <Field.Label
      >{m.common_note()}
      <span class="font-normal text-muted-foreground">{m.tables_optional_paren()}</span
      ></Field.Label
    >
    <Input
      bind:value={notes}
      autocomplete="off"
      maxlength={TABLE_LIMITS.notesMax}
      placeholder={m.tables_note_placeholder()}
      {disabled}
    />
  </Field.Root>
  <Button
    type="submit"
    size="touch"
    class={layout === 'band' ? 'shrink-0' : 'w-full'}
    disabled={busy || disabled}
    aria-busy={busy}
  >
    {busy ? m.tables_adding() : m.tables_add_to_waitlist()}
  </Button>
  {#if errors.form}<p role="alert" class="w-full text-[0.8125rem] text-destructive">
      {errors.form}
    </p>{/if}
  <GuestPrivacyLine
    restaurantName={w.page.businessName}
    slug={w.page.slug}
    surface="waitlist"
    audience="staff"
    class="w-full"
  />
</form>
