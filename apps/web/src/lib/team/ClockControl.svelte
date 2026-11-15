<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    ApiError,
    clockIn,
    clockOut,
    fetchClockCurrent,
    fetchMyShifts,
    formatDuration,
    minutesBetween,
    teamKeys,
    type CurrentClock,
  } from '@ocopus/client-core';
  import { createQuery, useNow, useQueryClient } from '@ocopus/client-core/svelte';
  import { TEAM_TEXT_MAX } from '@ocopus/domain/browser';
  import { Alert, Button, Field, Icon, Popover, Skeleton, Textarea, cn, toast } from '@ocopus/ui';
  import { browserStaffClient } from '$lib/session/staff';
  import type { ClockAccess } from './access';
  import { teamErrorMessage } from './errors';
  import { clockTime, dayLabel, nextDayMark } from './format';

  /**
   * The shell's time clock (team-brief §6.1, TEAM-FR-28/-29): one tap clocks
   * in, the pill then reads "On shift · 2 h 14" with a live dot, and its
   * popover holds the start, the elapsed time, notes and Clock out. One
   * request per tap (busy while in flight); a 409 from a double tap refetches
   * the true state silently. Offline it is disabled: clocking is never queued.
   *
   * `rail` sits in the app rail (folds to an icon in the compact rail), `bar`
   * in the phone top bar, `till` in the till's top bar (48 px).
   */
  interface Props {
    businessId: string;
    timezone: string;
    access: ClockAccess;
    variant?: 'rail' | 'bar' | 'till';
    /**
     * QA POS-6: the till's top bar on a narrow menu side (tablet portrait):
     * Clock in as its icon, on shift as the time only, so search keeps room.
     */
    compact?: boolean;
    /** Managers see attendance on the Team page; staff get their last shifts here. */
    showRecent?: boolean;
    class?: string;
  }

  let {
    businessId,
    timezone,
    access,
    variant = 'rail',
    compact = false,
    showRecent = true,
    class: className,
  }: Props = $props();

  const client = browserStaffClient();
  const queryClient = useQueryClient();
  const now = useNow(60_000);

  let open = $state(false);
  let busy = $state(false);
  let root = $state<HTMLElement | null>(null);
  let notes = $state('');
  let online = $state(typeof navigator === 'undefined' ? true : navigator.onLine);

  $effect(() => {
    const up = () => (online = true);
    const down = () => (online = false);
    window.addEventListener('online', up);
    window.addEventListener('offline', down);
    return () => {
      window.removeEventListener('online', up);
      window.removeEventListener('offline', down);
    };
  });

  const current = createQuery(() => ({
    queryKey: teamKeys.clockCurrent(businessId),
    queryFn: () => fetchClockCurrent(client, businessId),
    refetchOnWindowFocus: true,
    enabled: access.enabled,
  }));
  const recent = createQuery(() => ({
    queryKey: teamKeys.clockMine(businessId),
    queryFn: () => fetchMyShifts(client, businessId, 5),
    enabled: access.enabled && access.history && showRecent && open,
  }));

  // Refetched when the tab comes back (§10) by TanStack's own focus manager
  // (`refetchOnWindowFocus` above listens to `visibilitychange`). The shell
  // renders this twice (rail and phone bar) on one key, so that is one
  // request, not one per copy (perf-plan §2.1.3).

  // `C` toggles the popover (team-brief §10), on whichever clock is visible:
  // the rail's and the phone bar's are both in the DOM.
  function onKeydown(event: KeyboardEvent) {
    if (event.key !== 'c' && event.key !== 'C') return;
    if (event.metaKey || event.ctrlKey || event.altKey || !shift || !root?.offsetParent) return;
    const target = event.target as HTMLElement | null;
    if (target?.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]'))
      return;
    event.preventDefault();
    open = !open;
  }

  const shift = $derived(current.data?.shift ?? null);
  const notice = $derived(current.data?.autoClosedNotice ?? null);
  const elapsed = $derived(
    shift ? formatDuration(minutesBetween(shift.clockInAt, now.current)) : '',
  );
  const big = $derived(variant === 'till');

  function patch(next: Partial<CurrentClock>) {
    queryClient.setQueryData<CurrentClock>(teamKeys.clockCurrent(businessId), (old) => ({
      shift: null,
      autoClosedNotice: null,
      ...old,
      ...next,
    }));
  }

  const raced = (failure: unknown) =>
    failure instanceof ApiError &&
    (failure.code === 'SHIFT_ALREADY_OPEN' || failure.code === 'NO_OPEN_SHIFT');

  async function doClockIn() {
    if (busy || !online) return;
    busy = true;
    try {
      const started = await clockIn(client, businessId);
      patch({ shift: started });
      toast.success(m.team_clock_in_toast({ time: clockTime(started.clockInAt, timezone) }));
    } catch (failure) {
      if (raced(failure)) await current.refetch();
      else toast.error(teamErrorMessage(failure));
    } finally {
      busy = false;
    }
  }

  async function doClockOut() {
    if (busy || !online) return;
    busy = true;
    try {
      const done = await clockOut(client, businessId, notes);
      patch({ shift: null });
      open = false;
      notes = '';
      toast.success(m.team_clock_out_toast({ duration: formatDuration(done.durationMins) }), {
        description: done.autoClosed ? m.team_clock_out_capped() : undefined,
      });
      void queryClient.invalidateQueries({ queryKey: teamKeys.clock(businessId) });
      void queryClient.invalidateQueries({ queryKey: teamKeys.onDuty(businessId) });
    } catch (failure) {
      if (raced(failure)) {
        open = false;
        await current.refetch();
      } else toast.error(teamErrorMessage(failure));
    } finally {
      busy = false;
    }
  }

  const pill = $derived(
    cn(
      'gap-2 rounded-full font-medium tabular-nums',
      big ? 'h-12 px-4 text-sm' : 'h-11 px-3.5 text-sm',
      variant === 'rail' && 'w-full justify-start',
    ),
  );
</script>

<svelte:window onkeydown={onKeydown} />

{#if access.enabled}
  <div class={cn('min-w-0', className)} data-clock bind:this={root}>
    {#if current.isPending}
      <Skeleton
        class={cn('rounded-full', big ? 'h-12 w-32' : 'h-11 w-28', variant === 'rail' && 'w-full')}
      />
    {:else if current.isError && !current.data}
      <Button
        variant="outline"
        class={pill}
        onclick={() => current.refetch()}
        aria-label={m.team_clock_unavailable_retry()}
      >
        <Icon name="warning" size={16} class="text-warning" />
        <span data-rail-text>{m.team_clock_unavailable()}</span>
      </Button>
    {:else if !online && !shift}
      <Button variant="outline" class={pill} disabled title={m.team_clock_in_offline_hint()}>
        <Icon name="wifi-off" size={16} />
        <span data-rail-text>{m.team_clock_in_offline()}</span>
      </Button>
    {:else if !shift}
      <Button
        variant="outline"
        class={pill}
        loading={busy}
        onclick={doClockIn}
        aria-label={compact ? m.team_clock_in() : undefined}
      >
        <!-- CQ-19 (A-25): the words stay on the phone bar too; a bare round
             "play" icon read as anything but Clock in. -->
        <Icon name="clock-in" size={big ? 20 : 16} class="text-primary" />
        <span data-rail-text class={cn(compact && 'sr-only')}
          >{busy ? m.team_clock_clocking_in() : m.team_clock_in()}</span
        >
      </Button>
    {:else}
      <Popover.Root bind:open>
        <Popover.Trigger>
          {#snippet child({ props })}
            <Button
              {...props}
              variant="outline"
              class={cn(pill, 'border-primary/30 bg-primary/5 hover:bg-primary/10')}
              aria-label={m.team_clock_on_shift_aria({ elapsed })}
            >
              <span class="relative flex size-2.5 shrink-0" aria-hidden="true">
                <span
                  class="absolute inset-0 rounded-full bg-primary-ink opacity-40 motion-safe:animate-ping"
                ></span>
                <span class="relative size-2.5 rounded-full bg-primary-ink"></span>
              </span>
              <span data-rail-text class="text-foreground">
                <span class={cn(variant === 'bar' && 'max-sm:hidden', compact && 'hidden')}
                  >{m.team_clock_on_shift()}&nbsp;</span
                >{elapsed}
              </span>
            </Button>
          {/snippet}
        </Popover.Trigger>
        <Popover.Content
          side={variant === 'rail' ? 'right' : 'bottom'}
          align={variant === 'rail' ? 'start' : 'end'}
          sideOffset={variant === 'rail' ? 12 : 6}
          class="max-h-[min(40rem,calc(100dvh-2rem))] w-80 overflow-y-auto p-0"
          aria-label={m.team_clock_your_shift()}
        >
          <div class="flex flex-col gap-1 px-5 pt-5">
            <p class="text-[0.8125rem] text-muted-foreground">
              {m.team_clock_started({
                time: clockTime(shift.clockInAt, timezone),
                day: dayLabel(shift.clockInAt, timezone),
              })}
            </p>
            <p
              class="text-[2rem] leading-10 font-semibold tracking-[-0.02em] text-foreground tabular-nums"
            >
              {elapsed}
            </p>
          </div>
          {#if notice}
            <div class="px-5 pt-3">
              <Alert tone="warning">
                {m.team_clock_auto_closed({
                  day: dayLabel(notice.clockInAt, timezone),
                  time: notice.clockOutAt ? clockTime(notice.clockOutAt, timezone) : '—',
                })}
              </Alert>
            </div>
          {/if}
          <form
            class="flex flex-col gap-4 px-5 pt-4 pb-5"
            onsubmit={(e) => {
              e.preventDefault();
              void doClockOut();
            }}
          >
            <Field.Root>
              <Field.Label
                >{m.team_clock_notes()}
                <span class="font-normal text-muted-foreground">{m.team_optional_paren()}</span
                ></Field.Label
              >
              <Textarea bind:value={notes} rows={2} maxlength={TEAM_TEXT_MAX} />
            </Field.Root>
            <Button type="submit" size="touch" block loading={busy} disabled={!online}>
              <Icon name="clock-out" size={20} />
              {busy
                ? m.team_clock_clocking_out()
                : online
                  ? m.team_clock_out()
                  : m.team_clock_out_offline_hint()}
            </Button>
          </form>
          {#if showRecent && access.history}
            <div class="border-t px-5 py-4">
              <h3 class="text-[0.8125rem] font-medium text-muted-foreground">
                {m.team_clock_last_five()}
              </h3>
              {#if recent.isPending}
                <div class="mt-3 flex flex-col gap-2.5">
                  {#each [0, 1, 2] as i (i)}<Skeleton class="h-4 w-full" />{/each}
                </div>
              {:else if recent.isError}
                <p class="mt-2 text-[0.8125rem] text-muted-foreground">
                  {m.team_clock_recent_error()}
                  <Button variant="link" class="h-auto p-0" onclick={() => recent.refetch()}
                    >{m.common_retry()}</Button
                  >
                </p>
              {:else if (recent.data ?? []).filter((s) => s.status !== 'active').length === 0}
                <p class="mt-2 text-[0.8125rem] text-muted-foreground">
                  {m.team_clock_first_shift()}
                </p>
              {:else}
                <ul class="mt-2 flex flex-col divide-y text-[0.8125rem]">
                  {#each (recent.data ?? []).filter((s) => s.status !== 'active') as s (s.id)}
                    <li class="flex items-baseline justify-between gap-3 py-2 tabular-nums">
                      <span class="text-foreground">{dayLabel(s.clockInAt, timezone)}</span>
                      <span class="text-muted-foreground">
                        {clockTime(s.clockInAt, timezone)} – {s.clockOutAt
                          ? clockTime(s.clockOutAt, timezone)
                          : '—'}{nextDayMark(s.clockInAt, s.clockOutAt, timezone)}
                      </span>
                      <span class="font-medium text-foreground"
                        >{formatDuration(s.durationMins)}</span
                      >
                    </li>
                  {/each}
                </ul>
              {/if}
            </div>
          {/if}
        </Popover.Content>
      </Popover.Root>
    {/if}
  </div>
{/if}
