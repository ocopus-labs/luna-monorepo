<script lang="ts">
  import { formatDayKey, leaveDayCount, requestLeave } from '@ocopus/client-core';
  import { useQueryClient } from '@ocopus/client-core/svelte';
  import { LEAVE_TYPE_SUGGESTIONS, TEAM_TEXT_MAX } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Input, Sheet, Textarea, toast } from '@ocopus/ui';
  import { teamErrorMessage } from './errors';
  import { refreshSchedule } from './schedule';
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
      ? 'Say what kind of leave.'
      : type.trim().length > 50
        ? 'At most 50 characters.'
        : null,
    start: !KEY.test(start) ? 'Choose the first day.' : null,
    end: !KEY.test(end)
      ? 'Choose the last day.'
      : KEY.test(start) && end < start
        ? 'The last day can’t be before the first.'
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
      toast.success('Leave requested', {
        description: `${type.trim()} · ${days === 1 ? formatDayKey(start) : `${formatDayKey(start)} – ${formatDayKey(end)}`}`,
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
        <Sheet.Title>Request leave</Sheet.Title>
        <Sheet.Description
          >A manager approves or rejects it. Days are in the business’s time zone.</Sheet.Description
        >
      </Sheet.Header>
      <div class="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-6 py-5">
        <Field.Root invalid={touched && !!errors.type} required>
          <Field.Label>Type</Field.Label>
          <Input bind:value={type} maxlength={50} autocomplete="off" />
          <div
            class="flex flex-wrap items-center gap-1.5"
            role="group"
            aria-label="Suggested types"
          >
            {#each LEAVE_TYPE_SUGGESTIONS as s (s)}
              {#if type.trim().toLowerCase() !== s.toLowerCase()}
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  class="rounded-full"
                  onclick={() => (type = s)}>{s}</Button
                >
              {/if}
            {/each}
          </div>
          {#if touched && errors.type}<Field.Error>{errors.type}</Field.Error>{/if}
        </Field.Root>
        <div class="grid grid-cols-2 gap-3">
          <Field.Root invalid={touched && !!errors.start} required>
            <Field.Label>First day</Field.Label>
            <Input type="date" bind:value={start} />
            {#if touched && errors.start}<Field.Error>{errors.start}</Field.Error>{/if}
          </Field.Root>
          <Field.Root invalid={touched && !!errors.end} required>
            <Field.Label>Last day</Field.Label>
            <Input type="date" bind:value={end} min={start || undefined} />
            {#if touched && errors.end}<Field.Error>{errors.end}</Field.Error>{/if}
          </Field.Root>
        </div>
        {#if days}
          <p class="-mt-2 text-[0.8125rem] text-muted-foreground tabular-nums" role="status">
            {days === 1 ? formatDayKey(start) : `${formatDayKey(start)} – ${formatDayKey(end)}`} ·
            <span class="font-medium text-foreground">{days} {days === 1 ? 'day' : 'days'}</span>
          </p>
        {/if}
        <Field.Root>
          <Field.Label>Reason</Field.Label>
          <Textarea bind:value={reason} rows={3} maxlength={TEAM_TEXT_MAX} placeholder="Optional" />
          <Field.Description>Seen by managers and owners.</Field.Description>
        </Field.Root>
        {#if formError}<Alert tone="destructive">{formError}</Alert>{/if}
      </div>
      <div class="flex items-center gap-2 border-t px-6 py-4">
        <Button type="button" variant="outline" class="ml-auto" onclick={() => (open = false)}
          >Cancel</Button
        >
        <Button type="submit" loading={busy}>Request leave</Button>
      </div>
    </form>
  </Sheet.Content>
</Sheet.Root>
