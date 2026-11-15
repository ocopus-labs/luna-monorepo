<script lang="ts">
  import {
    ApiError,
    clockIn,
    fetchClockCurrent,
    teamKeys,
    toPresentedError,
  } from '@ocopus/client-core';
  import { createQuery, useQueryClient } from '@ocopus/client-core/svelte';
  import { m } from '@ocopus/i18n/messages';
  import { Alert, ConfirmDialog, toast } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import { clockTime } from '$lib/team/format';

  /**
   * CQ-22 (V-26): the owner's optional "ask staff to clock in before the
   * first sale" (`settings.clockInBeforeSale`, Settings › General). Charge or
   * Send while this person has no open shift asks them to clock in first,
   * then carries on with the sale. It asks, it doesn't police: while the
   * shift can't be read (loading, offline, an error) the sale goes ahead.
   * Shares the top bar clock's query, so clocking in either place counts.
   */
  interface Props {
    businessId: string;
    timezone: string;
    /** The setting is on and this person uses the time clock here. */
    enabled: boolean;
  }

  let { businessId, timezone, enabled }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const current = createQuery(() => ({
    queryKey: teamKeys.clockCurrent(businessId),
    queryFn: () => fetchClockCurrent(client, businessId),
    enabled,
  }));

  let open = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let next: (() => void) | null = null;

  /** True when `action` waits for the prompt (it runs once clocked in). */
  export function gate(action: () => void): boolean {
    if (!enabled || !current.data || current.data.shift) return false;
    next = action;
    error = null;
    open = true;
    return true;
  }

  function proceed() {
    open = false;
    const run = next;
    next = null;
    run?.();
  }

  async function confirm() {
    busy = true;
    error = null;
    try {
      const started = await clockIn(client, businessId);
      toast.success(m.team_clock_in_toast({ time: clockTime(started.clockInAt, timezone) }));
      await queryClient.invalidateQueries({ queryKey: teamKeys.clock(businessId) });
      proceed();
    } catch (failure) {
      // Clocked in on another device meanwhile: that counts.
      if (failure instanceof ApiError && failure.code === 'SHIFT_ALREADY_OPEN') {
        await current.refetch();
        proceed();
        return;
      }
      error = toPresentedError(failure).message;
    } finally {
      busy = false;
    }
  }
</script>

<ConfirmDialog
  bind:open
  title={m.pos_clock_in_first_title()}
  description={m.pos_clock_in_first_body()}
  confirmLabel={m.pos_clock_in_first_confirm()}
  {busy}
  onConfirm={confirm}
  onCancel={() => (next = null)}
>
  {#if error}<Alert tone="destructive">{error}</Alert>{/if}
</ConfirmDialog>
