<script lang="ts">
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
    const [h, m] = hhmm.split(':').map(Number);
    return new Date(
      Date.parse(zonedDayStart(key, tz)) + ((h ?? 0) * 60 + (m ?? 0)) * 60_000,
    ).toISOString();
  }

  const start = $derived(instant(inDate, inTime));
  const end = $derived(instant(outDate, outTime));
  const minutes = $derived(
    start && end ? Math.round((Date.parse(end) - Date.parse(start)) / 60_000) : null,
  );

  function validate(): boolean {
    const e: typeof errors = {};
    if (!start || !end) e.times = 'Give a clock-in and a clock-out date and time.';
    else if ((minutes ?? 0) <= 0) e.times = 'Clock-out must be after clock-in.';
    else if (Date.parse(end) > Date.now() + 60_000) e.times = 'Clock-out can’t be in the future.';
    else if ((minutes ?? 0) > 24 * 60) e.times = 'A clock entry is at most 24 hours.';
    if (!reason.trim()) e.reason = 'Say why you’re correcting it.';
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
      toast.success(`${displayName(shift.user?.name)}’s entry corrected`, {
        description: `${formatDuration(minutes)} worked.`,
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
        <Dialog.Title>Correct {displayName(shift?.user?.name)}’s times</Dialog.Title>
        <Dialog.Description
          >Times are in the business’s time zone. The original times are kept.</Dialog.Description
        >
      </Dialog.Header>
      <fieldset class="flex flex-col gap-3">
        <legend class="mb-1 text-sm font-medium text-foreground">Clock in</legend>
        <div class="grid grid-cols-[1fr_8rem] gap-3">
          <Input type="date" bind:value={inDate} aria-label="Clock-in date" />
          <Input type="time" bind:value={inTime} aria-label="Clock-in time" />
        </div>
      </fieldset>
      <fieldset class="flex flex-col gap-3">
        <legend class="mb-1 text-sm font-medium text-foreground">Clock out</legend>
        <div class="grid grid-cols-[1fr_8rem] gap-3">
          <Input type="date" bind:value={outDate} aria-label="Clock-out date" />
          <Input type="time" bind:value={outTime} aria-label="Clock-out time" />
        </div>
        {#if errors.times}
          <p role="alert" class="text-[0.8125rem] text-destructive">{errors.times}</p>
        {:else if minutes && minutes > 0}
          <p class="text-[0.8125rem] text-muted-foreground tabular-nums">
            {formatDuration(minutes)} worked
          </p>
        {/if}
      </fieldset>
      <Field.Root invalid={!!errors.reason}>
        <Field.Label>Reason</Field.Label>
        <Textarea
          bind:value={reason}
          rows={2}
          maxlength={TEAM_TEXT_MAX}
          placeholder="Forgot to clock out after closing."
        />
        {#if errors.reason}<Field.Error>{errors.reason}</Field.Error>{/if}
      </Field.Root>
      {#if errors.form}<Alert tone="destructive">{errors.form}</Alert>{/if}
      <Dialog.Footer class="flex-row gap-2 sm:justify-end">
        <Button type="button" variant="outline" class="max-sm:flex-1" onclick={() => (open = false)}
          >Cancel</Button
        >
        <Button type="submit" class="max-sm:flex-1" loading={busy}>Save correction</Button>
      </Dialog.Footer>
    </form>
  </Dialog.Content>
</Dialog.Root>
