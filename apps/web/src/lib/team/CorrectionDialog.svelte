<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    correctClockShift,
    dateKey,
    formatTime,
    zonedDayStart,
    type ClockShift,
  } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { TEAM_TEXT_MAX } from '@ocopus/domain/browser';
  import { Alert, Button, Dialog, Field, Input, Textarea, toast } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import { displayName, formatDuration } from './format';
  import { refreshTeam, type TeamWorkspace } from './workspace';

  /**
   * Correct a clock entry (team-brief §6.2, BE-TEAM-15; D7): the clock-in and
   * clock-out as business-timezone date and time, and a required reason. The
   * server refuses your own entries, a more senior member's, an end before the
   * start, an end in the future and anything over 24 h.
   */
  interface Props {
    open: boolean;
    w: TeamWorkspace;
    shift: ClockShift | null;
  }

  let { open = $bindable(false), w, shift }: Props = $props();
  const queryClient = useQueryClient();
  const tz = $derived(w.page.timezone);

  let inDate = $state('');
  let inTime = $state('');
  let outDate = $state('');
  let outTime = $state('');
  let reason = $state('');
  let busy = $state(false);
  let errors = $state<{ times?: string; reason?: string; form?: string }>({});

  $effect(() => {
    if (open && shift) {
      inDate = dateKey(shift.clockInAt, { timeZone: tz });
      inTime = formatTime(shift.clockInAt, { timeZone: tz });
      const end = shift.clockOutAt;
      outDate = end ? dateKey(end, { timeZone: tz }) : inDate;
      outTime = end ? formatTime(end, { timeZone: tz }) : '';
      reason = '';
      errors = {};
    }
  });

  /** Business-timezone wall time → instant. */
  function instant(key: string, hhmm: string): string | null {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || !/^\d{2}:\d{2}$/.test(hhmm)) return null;
    const [h, min] = hhmm.split(':').map(Number);
    return new Date(
      Date.parse(zonedDayStart(key, tz)) + ((h ?? 0) * 60 + (min ?? 0)) * 60_000,
    ).toISOString();
  }

  const start = $derived(instant(inDate, inTime));
  const end = $derived(instant(outDate, outTime));
  const minutes = $derived(
    start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60_000) : null,
  );

  function validate(): boolean {
    const e: typeof errors = {};
    if (!start || !end) e.times = m.team_correct_err_times();
    else if ((minutes ?? 0) <= 0) e.times = m.team_correct_err_order();
    else if (Date.parse(end) > Date.now() + 60_000) e.times = m.team_correct_err_future();
    else if ((minutes ?? 0) > 24 * 60) e.times = m.team_correct_err_long();
    if (!reason.trim()) e.reason = m.team_correct_err_reason();
    errors = e;
    return Object.keys(e).length === 0;
  }

  async function save(event: SubmitEvent) {
    event.preventDefault();
    if (!shift || busy || !validate() || !start || !end) return;
    busy = true;
    try {
      await correctClockShift(w.client, w.page.businessId, shift.id, {
        clockInAt: start,
        clockOutAt: end,
        reason: reason.trim(),
      });
      toast.success(m.team_correct_toast({ name: displayName(shift.user?.name) }), {
        description: m.team_worked_sentence({ duration: formatDuration(minutes) }),
      });
      open = false;
      await refreshTeam(queryClient, w.page.businessId);
    } catch (failure) {
      errors = { form: teamErrorMessage(failure) };
    } finally {
      busy = false;
    }
  }
</script>

<Dialog.Root bind:open>
  <Dialog.Content class="w-[min(28rem,calc(100%-2rem))]">
    <form class="flex flex-col gap-5" onsubmit={save} novalidate>
      <Dialog.Header>
        <Dialog.Title>{m.team_correct_title({ name: displayName(shift?.user?.name) })}</Dialog.Title>
        <Dialog.Description
          >{m.team_correct_desc()}</Dialog.Description
        >
      </Dialog.Header>
      <fieldset class="flex flex-col gap-3">
        <legend class="mb-1 text-sm font-medium text-foreground">{m.team_clock_in()}</legend>
        <div class="grid grid-cols-[1fr_8rem] gap-3">
          <Input type="date" bind:value={inDate} aria-label={m.team_correct_in_date()} />
          <Input type="time" bind:value={inTime} aria-label={m.team_correct_in_time()} />
        </div>
      </fieldset>
      <fieldset class="flex flex-col gap-3">
        <legend class="mb-1 text-sm font-medium text-foreground">{m.team_clock_out()}</legend>
        <div class="grid grid-cols-[1fr_8rem] gap-3">
          <Input type="date" bind:value={outDate} aria-label={m.team_correct_out_date()} />
          <Input type="time" bind:value={outTime} aria-label={m.team_correct_out_time()} />
        </div>
        {#if errors.times}
          <p role="alert" class="text-[0.8125rem] text-destructive">{errors.times}</p>
        {:else if minutes && minutes > 0}
          <p class="text-[0.8125rem] text-muted-foreground tabular-nums">
            {m.team_worked({ duration: formatDuration(minutes) })}
          </p>
        {/if}
      </fieldset>
      <Field.Root invalid={!!errors.reason}>
        <Field.Label>{m.common_reason()}</Field.Label>
        <Textarea
          bind:value={reason}
          rows={2}
          maxlength={TEAM_TEXT_MAX}
          placeholder={m.team_correct_reason_placeholder()}
        />
        {#if errors.reason}<Field.Error>{errors.reason}</Field.Error>{/if}
      </Field.Root>
      {#if errors.form}<Alert tone="destructive">{errors.form}</Alert>{/if}
      <Dialog.Footer class="flex-row gap-2 sm:justify-end">
        <Button type="button" variant="outline" class="max-sm:flex-1" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" class="max-sm:flex-1" loading={busy}>{m.team_correct_save()}</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
