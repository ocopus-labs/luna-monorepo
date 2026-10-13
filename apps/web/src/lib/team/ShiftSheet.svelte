<script lang="ts" module>
  import type { RosterShift } from '@ocopus/client-core';

  export type ShiftDraft =
    | { kind: 'new'; memberId?: string; date: string }
    | { kind: 'edit'; shift: RosterShift; memberName: string };
</script>

<script lang="ts">
  import {
    cancelShift,
    checkShiftConflicts,
    createShift,
    formatDayKey,
    isOvernight,
    shiftConflictsOf,
    shiftLength,
    shiftTimesLong,
    updateShift,
    type ShiftConflict,
    type ShiftTemplate,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { untrack } from 'svelte';
  import { SHIFT_BREAK_MAX, TEAM_TEXT_MAX } from '@ocopus/domain/browser';
  import {
    Alert,
    Button,
    Combobox,
    ConfirmDialog,
    Field,
    Icon,
    Input,
    Select,
    Sheet,
    Spinner,
    Textarea,
    TimeInput,
    toast,
    cn,
  } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import { conflictLabel, hoursLabel, refreshSchedule, toneBar } from './schedule';
  import type { TeamWorkspace } from './workspace';

  /**
   * Add, edit, move or cancel a shift (team-brief §7.2, BE-TEAM-20..23). The
   * conflict pre-check runs 300 ms after the times settle; a 409 keeps the
   * sheet open and lists the clashes in it, never a toast. There is no "Save
   * anyway" (D13): a clash has to be resolved. Without manage rights the
   * sheet is read-only (staff opening their own shift).
   */
  interface Props {
    open: boolean;
    w: TeamWorkspace;
    draft: ShiftDraft | null;
    members: readonly { value: string; label: string }[];
    templates: readonly ShiftTemplate[];
    manage: boolean;
  }

  let { open = $bindable(false), w, draft, members, templates, manage }: Props = $props();
  const queryClient = useQueryClient();

  let memberId = $state('');
  let date = $state('');
  let templateId = $state('');
  let start = $state('09:00');
  let end = $state('17:00');
  let breakMins = $state('0');
  let notes = $state('');
  let busy = $state(false);
  let formError = $state<string | null>(null);
  let conflicts = $state<ShiftConflict[]>([]);
  let checking = $state(false);
  let confirmCancel = $state(false);
  let cancelling = $state(false);
  let touched = $state(false);
  /** Bumped when the form is (re)initialised, so the member combobox shows the new value. */
  let formKey = $state(0);

  const editing = $derived(draft?.kind === 'edit' ? draft.shift : null);
  const readOnly = $derived(!manage || w.page.access.schedule.graceReadOnly);

  $effect(() => {
    if (!open || !draft) return;
    formError = null;
    conflicts = [];
    touched = false;
    if (draft.kind === 'edit') {
      const s = draft.shift;
      memberId = s.businessUserId;
      date = s.date;
      templateId = s.templateId ?? '';
      start = s.startTime;
      end = s.endTime;
      breakMins = String(s.breakMinutes ?? 0);
      notes = s.notes ?? '';
    } else {
      memberId = draft.memberId ?? '';
      date = draft.date;
      templateId = '';
      start = '09:00';
      end = '17:00';
      breakMins = '0';
      notes = '';
    }
    formKey = untrack(() => formKey) + 1;
  });

  function pickTemplate(id: string) {
    templateId = id;
    const t = templates.find((x) => x.id === id);
    if (t) {
      start = t.startTime;
      end = t.endTime;
      breakMins = String(t.breakMinutes ?? 0);
    }
  }

  const length = $derived(shiftLength(start, end));
  const overnight = $derived(isOvernight(start, end));
  const breakN = $derived(Number.parseInt(breakMins || '0', 10));
  const timesError = $derived.by(() => {
    if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end))
      return 'Give a start and an end time.';
    if (start === end) return 'A shift needs a start and an end.';
    return null;
  });
  const breakError = $derived.by(() => {
    if (!Number.isFinite(breakN) || breakN < 0 || breakN > SHIFT_BREAK_MAX)
      return `A break is 0 to ${SHIFT_BREAK_MAX} minutes.`;
    if (length !== null && breakN >= length) return 'The break must be shorter than the shift.';
    return null;
  });
  const memberError = $derived(touched && !memberId ? 'Choose who works this shift.' : null);
  const dateError = $derived(touched && !/^\d{4}-\d{2}-\d{2}$/.test(date) ? 'Choose a day.' : null);

  // ── Conflict pre-check, debounced 300 ms ──
  let seq = 0;
  $effect(() => {
    if (!open || readOnly || !memberId || !/^\d{4}-\d{2}-\d{2}$/.test(date) || timesError) {
      conflicts = [];
      return;
    }
    const args = {
      businessUserId: memberId,
      date,
      startTime: start,
      endTime: end,
      excludeShiftId: editing?.id,
    };
    const mine = ++seq;
    checking = true;
    const t = setTimeout(async () => {
      try {
        const found = await checkShiftConflicts(w.client, w.page.businessId, args);
        if (mine === seq) conflicts = found;
      } catch {
        // The save re-checks on the server; a failed pre-check just shows nothing.
        if (mine === seq) conflicts = [];
      } finally {
        if (mine === seq) checking = false;
      }
    }, 300);
    return () => clearTimeout(t);
  });

  async function save(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || readOnly || !memberId || !date || timesError || breakError || conflicts.length > 0)
      return;
    busy = true;
    formError = null;
    const body = {
      businessUserId: memberId,
      date,
      startTime: start,
      endTime: end,
      breakMinutes: breakN,
      ...(notes.trim() ? { notes: notes.trim() } : {}),
    };
    try {
      if (editing) {
        await updateShift(w.client, w.page.businessId, editing.id, {
          ...body,
          templateId: templateId || null,
          notes: notes.trim(),
        });
        toast.success('Shift saved');
      } else {
        await createShift(w.client, w.page.businessId, {
          ...body,
          ...(templateId ? { templateId } : {}),
        });
        toast.success('Shift added', {
          description: `${formatDayKey(date)} · ${shiftTimesLong(start, end)}`,
        });
      }
      open = false;
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      const clashes = shiftConflictsOf(failure);
      if (clashes.length > 0) conflicts = clashes;
      else formError = teamErrorMessage(failure);
    } finally {
      busy = false;
    }
  }

  async function doCancel() {
    if (!editing || cancelling) return;
    cancelling = true;
    try {
      await cancelShift(w.client, w.page.businessId, editing.id);
      toast.success('Shift cancelled', {
        description: `${formatDayKey(editing.date)} · ${shiftTimesLong(editing.startTime, editing.endTime)}`,
      });
      confirmCancel = false;
      open = false;
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      confirmCancel = false;
      formError = teamErrorMessage(failure);
      await refreshSchedule(queryClient, w.page.businessId);
    } finally {
      cancelling = false;
    }
  }

  const templateOptions = $derived([
    { value: '', label: 'No template' },
    ...templates.map((t) => ({ value: t.id, label: `${t.name} · ${t.startTime}–${t.endTime}` })),
  ]);
  const title = $derived(readOnly ? 'Shift' : editing ? 'Edit shift' : 'Add shift');
  const memberName = $derived(
    members.find((m) => m.value === memberId)?.label ??
      (draft?.kind === 'edit' ? draft.memberName : ''),
  );
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(26.25rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={save} novalidate>
      <Sheet.Header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title>{title}</Sheet.Title>
        <Sheet.Description>
          {#if readOnly && editing}{memberName} · {formatDayKey(editing.date)}{:else}Times are in
            the business’s time zone.{/if}
        </Sheet.Description>
      </Sheet.Header>

      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        {#if readOnly && editing}
          <dl class="flex flex-col divide-y text-[0.875rem]">
            <div class="flex items-center justify-between gap-4 py-3">
              <dt class="text-muted-foreground">Time</dt>
              <dd class="font-semibold text-foreground tabular-nums">
                {shiftTimesLong(editing.startTime, editing.endTime)}{#if editing.overnight}<span
                    class="ml-1 text-muted-foreground">+1</span
                  >{/if}
              </dd>
            </div>
            {#if editing.template}
              <div class="flex items-center justify-between gap-4 py-3">
                <dt class="text-muted-foreground">Template</dt>
                <dd class="flex items-center gap-2 text-foreground">
                  <span
                    class={cn('h-3.5 w-0.75 rounded-full', toneBar(editing.template.color))}
                    aria-hidden="true"
                  ></span>{editing.template.name}
                </dd>
              </div>
            {/if}
            <div class="flex items-center justify-between gap-4 py-3">
              <dt class="text-muted-foreground">Break</dt>
              <dd class="text-foreground tabular-nums">
                {editing.breakMinutes ? `${editing.breakMinutes} min` : 'None'}
              </dd>
            </div>
            <div class="flex items-center justify-between gap-4 py-3">
              <dt class="text-muted-foreground">Scheduled</dt>
              <dd class="text-foreground tabular-nums">
                {hoursLabel(
                  Math.max(
                    0,
                    (shiftLength(editing.startTime, editing.endTime) ?? 0) -
                      (editing.breakMinutes ?? 0),
                  ),
                )}
              </dd>
            </div>
            {#if editing.notes}
              <div class="flex flex-col gap-1 py-3">
                <dt class="text-muted-foreground">Notes</dt>
                <dd class="whitespace-pre-line text-foreground">{editing.notes}</dd>
              </div>
            {/if}
          </dl>
          {#if manage && w.page.access.schedule.graceReadOnly}
            <p class="text-[0.8125rem] text-muted-foreground">
              The rota is read-only while the plan is in its grace period.
            </p>
          {/if}
        {:else}
          <Field.Root invalid={!!memberError} required>
            <Field.Label>Who</Field.Label>
            {#key formKey}
              <Combobox
                bind:value={memberId}
                options={members}
                placeholder="Search the team…"
                emptyText="Nobody by that name"
              />
            {/key}
            {#if memberError}<Field.Error>{memberError}</Field.Error>{/if}
          </Field.Root>

          <Field.Root invalid={!!dateError} required>
            <Field.Label>Day</Field.Label>
            <Input type="date" bind:value={date} />
            {#if dateError}<Field.Error>{dateError}</Field.Error>{:else if date}<Field.Description
                >{formatDayKey(date)}</Field.Description
              >{/if}
          </Field.Root>

          {#if templates.length > 0}
            <Field.Root>
              <Field.Label>Template</Field.Label>
              <Select value={templateId} options={templateOptions} onValueChange={pickTemplate} />
              <Field.Description>Copies its times and break.</Field.Description>
            </Field.Root>
          {/if}

          <div class="flex flex-col gap-2">
            <div class="grid grid-cols-[1fr_auto_1fr_3.5rem] items-end gap-2">
              <Field.Root invalid={touched && !!timesError} required>
                <Field.Label>Start</Field.Label>
                <TimeInput bind:value={start} class="w-full" />
              </Field.Root>
              <span class="pb-3 text-muted-foreground" aria-hidden="true">–</span>
              <Field.Root invalid={touched && !!timesError} required>
                <Field.Label>End</Field.Label>
                <TimeInput bind:value={end} class="w-full" />
              </Field.Root>
              <span class="pb-3 text-right text-[0.8125rem] text-muted-foreground tabular-nums">
                {#if length && !timesError}{hoursLabel(length - (breakError ? 0 : breakN))}{/if}
              </span>
            </div>
            {#if timesError && touched}
              <p role="alert" class="text-[0.8125rem] text-destructive">{timesError}</p>
            {:else if overnight}
              <Alert tone="warning" role="status">Overnight shift: it ends the next day.</Alert>
            {/if}
          </div>

          <Field.Root invalid={!!breakError}>
            <Field.Label>Break (minutes)</Field.Label>
            <Input
              type="number"
              inputmode="numeric"
              min={0}
              max={SHIFT_BREAK_MAX}
              step={5}
              bind:value={breakMins}
              class="w-28 tabular-nums"
            />
            {#if breakError}<Field.Error>{breakError}</Field.Error>{:else}<Field.Description
                >Unpaid, up to {SHIFT_BREAK_MAX}.</Field.Description
              >{/if}
          </Field.Root>

          <Field.Root>
            <Field.Label>Notes</Field.Label>
            <Textarea
              bind:value={notes}
              rows={2}
              maxlength={TEAM_TEXT_MAX}
              placeholder="Opening, cover the bar"
            />
            <Field.Description>Only managers and this person see notes.</Field.Description>
          </Field.Root>

          {#if conflicts.length > 0}
            <Alert
              tone="destructive"
              title="Clashes with {conflicts.length === 1
                ? 'a shift'
                : `${conflicts.length} shifts`}"
            >
              <ul class="mt-1 flex flex-col gap-0.5 tabular-nums">
                {#each conflicts as c (c.shiftId)}<li>{conflictLabel(c)}</li>{/each}
              </ul>
              <p class="mt-1.5">Change the times or the day; overlapping shifts can’t be saved.</p>
            </Alert>
          {:else if checking}
            <p class="flex items-center gap-2 text-[0.8125rem] text-muted-foreground" role="status">
              <Spinner class="size-3.5" />Checking for clashes…
            </p>
          {/if}
          {#if formError}<Alert tone="destructive">{formError}</Alert>{/if}
        {/if}
      </div>

      <div class="flex items-center gap-2 border-t px-6 py-4">
        {#if readOnly}
          <Button type="button" variant="outline" class="ml-auto" onclick={() => (open = false)}
            >Close</Button
          >
        {:else}
          {#if editing}
            <Button
              type="button"
              variant="destructive-ghost"
              class="-ml-3"
              onclick={() => (confirmCancel = true)}
            >
              <Icon name="trash" size={16} />Cancel shift
            </Button>
          {/if}
          <Button type="button" variant="outline" class="ml-auto" onclick={() => (open = false)}
            >Close</Button
          >
          <Button type="submit" loading={busy} disabled={conflicts.length > 0}
            >{editing ? 'Save' : 'Add shift'}</Button
          >
        {/if}
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>

{#if editing}
  <ConfirmDialog
    bind:open={confirmCancel}
    title="Cancel this shift?"
    description="{memberName} · {formatDayKey(editing.date)} · {shiftTimesLong(
      editing.startTime,
      editing.endTime,
    )}. It leaves the rota; the record is kept."
    confirmLabel="Cancel shift"
    cancelLabel="Keep it"
    tone="destructive"
    busy={cancelling}
    onConfirm={doCancel}
  />
{/if}
