<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { formatDayKey, leaveDayCount, requestLeave } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { LEAVE_TYPE_SUGGESTIONS, TEAM_TEXT_MAX } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Input, Sheet, Textarea, toast } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import { leaveTypeLabel, refreshSchedule } from './schedule';
  import type { TeamWorkspace } from './workspace';

  /**
   * Request leave (team-brief §8): a free-text type (≤ 50) with Annual, Sick,
   * Unpaid and Personal as one-tap suggestions; first and last day as
   * business date keys, last ≥ first; an optional reason (≤ 500).
   */
  interface Props {
    open: boolean;
    w: TeamWorkspace;
  }

  let { open = $bindable(false), w }: Props = $props();
  const queryClient = useQueryClient();

  let type = $state('Annual');
  let start = $state('');
  let end = $state('');
  let reason = $state('');
  let busy = $state(false);
  let touched = $state(false);
  let formError = $state<string | null>(null);

  $effect(() => {
    if (!open) return;
    const today = w.today();
    type = 'Annual';
    start = today;
    end = today;
    reason = '';
    touched = false;
    formError = null;
  });

  const KEY = /^\d{4}-\d{2}-\d{2}$/;
  const errors = $derived({
    type: !type.trim()
      ? m.team_leave_err_type()
      : type.trim().length > 50
        ? m.team_leave_err_type_long()
        : null,
    start: !KEY.test(start) ? m.team_leave_err_first() : null,
    end: !KEY.test(end)
      ? m.team_leave_err_last()
      : KEY.test(start) && end < start
        ? m.team_leave_err_order()
        : null,
  });
  const days = $derived(
    KEY.test(start) && KEY.test(end) && end >= start
      ? leaveDayCount({ startDate: start, endDate: end })
      : null,
  );

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    if (busy || errors.type || errors.start || errors.end) return;
    busy = true;
    formError = null;
    try {
      await requestLeave(w.client, w.page.businessId, {
        type: type.trim(),
        startDate: start,
        endDate: end,
        ...(reason.trim() ? { reason: reason.trim() } : {}),
      });
      toast.success(m.team_leave_requested(), {
        description: `${leaveTypeLabel(type.trim())} · ${days === 1 ? formatDayKey(start) : `${formatDayKey(start)} – ${formatDayKey(end)}`}`,
      });
      open = false;
      await refreshSchedule(queryClient, w.page.businessId);
    } catch (failure) {
      formError = teamErrorMessage(failure);
    } finally {
      busy = false;
    }
  }
</script>

<Sheet.Root bind:open>
  <Sheet.Content side="right" class="flex w-[min(26.25rem,100%)] flex-col gap-0 p-0 max-sm:w-full">
    <form class="flex min-h-0 flex-1 flex-col" onsubmit={submit} novalidate>
      <Sheet.Header class="border-b px-6 pt-6 pb-4">
        <Sheet.Title>{m.team_leave_request()}</Sheet.Title>
        <Sheet.Description
          >{m.team_leave_sheet_desc()}</Sheet.Description
        >
      </Sheet.Header>
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <Field.Root invalid={touched && !!errors.type} required>
          <Field.Label>{m.team_leave_type()}</Field.Label>
          <Input bind:value={type} maxlength={50} autocomplete="off" />
          <div
            class="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label={m.team_leave_suggested()}
          >
            {#each LEAVE_TYPE_SUGGESTIONS as s (s)}
              {#if type.trim().toLowerCase() !== s.toLowerCase()}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  class="rounded-full"
                  onclick={() => (type = s)}>{leaveTypeLabel(s)}</Button
                >
              {/if}
            {/each}
          </div>
          {#if touched && errors.type}<Field.Error>{errors.type}</Field.Error>{/if}
        </Field.Root>
        <div class="grid grid-cols-2 gap-3">
          <Field.Root invalid={touched && !!errors.start} required>
            <Field.Label>{m.team_leave_first_day()}</Field.Label>
            <Input type="date" bind:value={start} />
            {#if touched && errors.start}<Field.Error>{errors.start}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={touched && !!errors.end} required>
            <Field.Label>{m.team_leave_last_day()}</Field.Label>
            <Input type="date" bind:value={end} min={start || undefined} />
            {#if touched && errors.end}<Field.Error>{errors.end}</Field.Error>{/if}
          </Field.Root>
        </div>
        {#if days}
          <p class="-mt-2 text-[0.8125rem] text-muted-foreground tabular-nums" role="status">
            {days === 1 ? formatDayKey(start) : `${formatDayKey(start)} – ${formatDayKey(end)}`} ·
            <span class="font-medium text-foreground">{m.team_days_count({ count: days })}</span>
          </p>
        {/if}
        <Field.Root>
          <Field.Label>{m.common_reason()}</Field.Label>
          <Textarea bind:value={reason} rows={3} maxlength={TEAM_TEXT_MAX} placeholder={m.common_optional()} />
          <Field.Description>{m.team_leave_reason_hint()}</Field.Description>
        </Field.Root>
        {#if formError}<Alert tone="destructive">{formError}</Alert>{/if}
      </div>
      <div class="flex items-center gap-2 border-t px-6 py-4">
        <Button type="button" variant="outline" class="ml-auto" onclick={() => (open = false)}
          >{m.common_cancel()}</Button
        >
        <Button type="submit" loading={busy}>{m.team_leave_request()}</Button>
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
