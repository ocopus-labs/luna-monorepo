<script lang="ts" module>
  import type { LeaveRequest, RosterShift } from '@ocopus/client-core';

  export interface RosterRow {
    /** BusinessUser id. */
    readonly id: string;
    readonly name: string;
    readonly image: string | null;
    readonly roleLabel: string;
    readonly minutes: number;
    readonly mine: boolean;
    readonly shifts: Readonly<Record<string, readonly RosterShift[]>>;
    readonly leave: Readonly<
      Record<string, { leave: LeaveRequest; first: boolean; last: boolean }>
    >;
    /** Today's clock-in time ("08:55"), if any. */
    readonly inAt: string | null;
  }

  export type ChipAttendance = { kind: 'in'; at: string } | { kind: 'not-in' } | null;
</script>

<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import { scheduledMinutes } from '@ocopus/client-core';
  import { Avatar, Icon, IconButton, cn } from '@ocopus/ui';
  import { cloudImage } from '$lib/media/image';
  import ShiftChip from './ShiftChip.svelte';
  import { dayHeader, hoursLabel, leaveTypeLabel } from './schedule';

  /**
   * The week rota (team-brief §7.1): members down the side, seven business
   * days across, shifts as chips (the one card), leave as a hatched band
   * across the days it covers, and today's attendance on today's column. It
   * sits on the page surface as a table, not in a card.
   *
   * Keyboard (§10): arrows move the cell cursor; Tab reaches the chips in the
   * current cell; Enter on the cell opens its first shift or adds one; `[`,
   * `]` and `T` are the page's. Managers drag a chip to another person or day.
   */
  interface Props {
    days: readonly string[];
    today: string;
    rows: readonly RosterRow[];
    manage: boolean;
    /** Attendance on today's chips (MANAGER+, BE-TEAM-13). */
    attendance: (row: RosterRow, shift: RosterShift) => ChipAttendance;
    onadd: (memberId: string, day: string) => void;
    onopen: (shift: RosterShift, row: RosterRow) => void;
    onmove: (shift: RosterShift, memberId: string, day: string) => void;
  }

  let { days, today, rows, manage, attendance, onadd, onopen, onmove }: Props = $props();

  const DRAG_TYPE = 'application/x-ocopus-shift';
  let cursor = $state<{ r: number; d: number }>({ r: 0, d: 0 });
  let gridEl = $state<HTMLElement | null>(null);
  let dropTarget = $state<string | null>(null);
  let dragging = $state<string | null>(null);

  $effect(() => {
    // Start the cursor on today's column when the week contains it.
    const i = days.indexOf(today);
    cursor = { r: 0, d: i >= 0 ? i : 0 };
  });

  const allShifts = $derived(
    new Map(
      rows.flatMap((r) =>
        Object.values(r.shifts)
          .flat()
          .map((s) => [s.id, s] as const),
      ),
    ),
  );

  const totals = $derived(
    days.map((d) => {
      let count = 0;
      let minutes = 0;
      for (const r of rows) {
        for (const s of r.shifts[d] ?? []) {
          count++;
          minutes += scheduledMinutes(s);
        }
      }
      return { count, minutes };
    }),
  );
  const showTotals = $derived(manage && rows.length > 0);

  function focusCell(r: number, d: number) {
    cursor = {
      r: Math.max(0, Math.min(rows.length - 1, r)),
      d: Math.max(0, Math.min(days.length - 1, d)),
    };
    queueMicrotask(() =>
      gridEl?.querySelector<HTMLElement>(`[data-cell="${cursor.r}:${cursor.d}"]`)?.focus(),
    );
  }

  function onCellKey(event: KeyboardEvent, r: number, d: number) {
    const keys: Record<string, [number, number]> = {
      ArrowRight: [0, 1],
      ArrowLeft: [0, -1],
      ArrowDown: [1, 0],
      ArrowUp: [-1, 0],
    };
    const move = keys[event.key];
    if (move) {
      event.preventDefault();
      focusCell(r + move[0], d + move[1]);
    } else if (event.key === 'Home') {
      event.preventDefault();
      focusCell(r, 0);
    } else if (event.key === 'End') {
      event.preventDefault();
      focusCell(r, days.length - 1);
    } else if (event.key === 'Enter' || event.key === ' ') {
      const row = rows[r];
      const day = days[d];
      // Enter on a chip is the chip's own click.
      if (!row || !day || event.target !== event.currentTarget) return;
      event.preventDefault();
      const first = row.shifts[day]?.[0];
      if (first) onopen(first, row);
      else if (manage && !row.leave[day]) onadd(row.id, day);
    }
  }

  function onDrop(event: DragEvent, row: RosterRow, day: string) {
    dropTarget = null;
    const id = event.dataTransfer?.getData(DRAG_TYPE);
    const shift = id ? allShifts.get(id) : undefined;
    if (!shift) return;
    event.preventDefault();
    if (shift.businessUserId === row.id && shift.date === day) return;
    onmove(shift, row.id, day);
  }
</script>

<div
  bind:this={gridEl}
  role="grid"
  aria-label={m.team_roster_aria({ count: rows.length })}
  aria-rowcount={rows.length + 1 + (showTotals ? 1 : 0)}
  class="roster relative overflow-x-auto overscroll-x-contain border-y"
>
  <div
    class="grid min-w-[52rem] xl:min-w-0"
    style:grid-template-columns="var(--roster-name) repeat(7, minmax(var(--roster-day), 1fr))"
  >
    <!-- Header -->
    <div role="row" class="contents" aria-rowindex={1}>
      <div
        role="columnheader"
        class="sticky left-0 z-20 flex items-end border-b bg-background py-2.5 pr-3 text-[0.75rem] font-medium text-muted-foreground"
      >
        <span>{m.team_roster_people({ count: rows.length })}</span>
      </div>
      {#each days as d (d)}
        {@const h = dayHeader(d)}
        {@const isToday = d === today}
        <div
          role="columnheader"
          aria-label={isToday
            ? m.team_roster_day_today({ day: `${h.weekday} ${h.day} ${h.month}` })
            : `${h.weekday} ${h.day} ${h.month}`}
          class={cn(
            'flex items-baseline gap-1.5 border-b border-l px-3 pt-3 pb-2',
            isToday && 'bg-primary/6',
          )}
        >
          <span
            class={cn(
              'text-[0.75rem] font-medium',
              isToday ? 'text-primary' : 'text-muted-foreground',
            )}>{h.weekday}</span
          >
          <span
            class={cn(
              'text-[0.9375rem] font-semibold tabular-nums',
              isToday ? 'text-primary' : 'text-foreground',
            )}>{h.day}</span
          >
          {#if isToday}<span
              class="ml-auto text-[0.6875rem] font-semibold tracking-wide text-primary uppercase"
              >{m.common_today()}</span
            >{/if}
        </div>
      {/each}
    </div>

    <!-- Rows -->
    {#each rows as row, r (row.id)}
      <div role="row" class="contents" aria-rowindex={r + 2}>
        <div
          role="rowheader"
          class={cn(
            'sticky left-0 z-10 flex min-h-[4.25rem] items-center gap-3 border-b bg-background py-2 pr-3',
            row.mine && 'border-l-3 border-l-primary pl-2.5',
          )}
        >
          <Avatar
            name={row.name}
            src={cloudImage(row.image, 'avatar')}
            size="sm"
            class="max-[89.99rem]:hidden"
          />
          <span class="flex min-w-0 flex-col">
            <span class="truncate text-[0.875rem] leading-5 font-medium text-foreground"
              >{row.name}{#if row.mine}<span
                  class="ml-1.5 text-[0.75rem] font-normal text-muted-foreground">{m.team_you()}</span
                >{/if}</span
            >
            <span class="truncate text-[0.75rem] leading-4 text-muted-foreground tabular-nums"
              >{row.minutes > 0
                ? `${row.roleLabel} · ${hoursLabel(row.minutes)}`
                : row.roleLabel}</span
            >
          </span>
        </div>
        {#each days as d, di (d)}
          {@const chips = row.shifts[d] ?? []}
          {@const band = row.leave[d]}
          {@const isToday = d === today}
          {@const key = `${row.id}:${d}`}
          {@const active = cursor.r === r && cursor.d === di}
          <div
            role="gridcell"
            data-cell="{r}:{di}"
            tabindex={active ? 0 : -1}
            onkeydown={(e) => onCellKey(e, r, di)}
            onfocusin={() => (cursor = { r, d: di })}
            ondragover={(e) => {
              if (!manage || !dragging) return;
              e.preventDefault();
              if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
              dropTarget = key;
            }}
            ondragleave={() => {
              if (dropTarget === key) dropTarget = null;
            }}
            ondrop={(e) => onDrop(e, row, d)}
            class={cn(
              'group relative flex min-h-[4.25rem] flex-col gap-1 border-b border-l p-1.5 outline-none',
              'focus-visible:z-[5] focus-visible:ring-3 focus-visible:ring-ring focus-visible:ring-inset',
              isToday && 'bg-primary/4',
              dropTarget === key && 'bg-primary/10 ring-2 ring-primary ring-inset',
            )}
          >
            {#if band}
              <span class="sr-only"
                >{band.leave.status === 'pending'
                  ? m.team_roster_leave_pending_sr({ type: leaveTypeLabel(band.leave.type) })
                  : m.team_roster_leave_approved_sr({ type: leaveTypeLabel(band.leave.type) })}</span
              >
            {:else if chips.length === 0}
              <span class="sr-only">{m.team_roster_no_shift()}</span>
            {/if}
            {#if band}
              <div
                class={cn(
                  'pointer-events-none absolute inset-y-1.5 flex items-start overflow-hidden hatch',
                  band.first ? 'left-1.5 rounded-l-lg' : '-left-px',
                  band.last ? 'right-1.5 rounded-r-lg' : '-right-px',
                  band.leave.status === 'pending'
                    ? 'bg-warning-soft/70 text-warning/45'
                    : 'bg-muted/80 text-muted-foreground/25',
                )}
                aria-hidden="true"
              >
                {#if band.first || di === 0}
                  <span
                    class="m-1.5 flex max-w-[calc(100%-0.75rem)] flex-col rounded-md bg-card/95 px-1.5 py-1 text-[0.6875rem] leading-4 shadow-xs"
                  >
                    <span class="flex items-center gap-1 truncate font-medium text-foreground"
                      ><Icon
                        name="leave"
                        size={16}
                        class="size-3.5 shrink-0 text-muted-foreground"
                      />{leaveTypeLabel(band.leave.type)}</span
                    >
                    <span
                      class={band.leave.status === 'pending'
                        ? 'font-medium text-warning-soft-foreground'
                        : 'text-muted-foreground'}
                      >{band.leave.status === 'pending'
                        ? m.team_leave_status_pending()
                        : m.team_roster_on_leave()}</span
                    >
                  </span>
                {/if}
              </div>
            {/if}
            {#each chips as s (s.id)}
              <!-- The drag lives on a wrapper: some browsers won't start a drag from a <button>. -->
              <div
                class={cn(
                  'relative',
                  manage && 'cursor-grab active:cursor-grabbing',
                  dragging === s.id && 'opacity-50',
                )}
                draggable={manage ? 'true' : undefined}
                role="presentation"
                ondragstart={(e) => {
                  if (!manage || !e.dataTransfer) return;
                  e.dataTransfer.setData(DRAG_TYPE, s.id);
                  e.dataTransfer.effectAllowed = 'move';
                  dragging = s.id;
                }}
                ondragend={() => {
                  dragging = null;
                  dropTarget = null;
                }}
              >
                <ShiftChip
                  shift={s}
                  who={row.name}
                  attendance={isToday ? attendance(row, s) : null}
                  tabindex={active ? 0 : -1}
                  onclick={() => onopen(s, row)}
                />
              </div>
            {/each}
            {#if manage && !band && chips.length === 0}
              <IconButton
                label={m.team_roster_add_shift({
                  name: row.name,
                  day: `${dayHeader(d).weekday} ${dayHeader(d).day}`,
                })}
                icon="plus"
                variant="ghost"
                size="sm"
                tabindex={-1}
                class="m-auto text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100 hover:text-primary pointer-coarse:opacity-60"
                onclick={() => onadd(row.id, d)}
              />
            {/if}
          </div>
        {/each}
      </div>
    {/each}

    <!-- Day totals -->
    {#if showTotals}
      <div role="row" class="contents" aria-rowindex={rows.length + 2}>
        <div
          role="rowheader"
          class="sticky left-0 z-10 bg-background py-2.5 pr-3 text-[0.75rem] font-medium text-muted-foreground"
        >
          {m.team_roster_scheduled()}
        </div>
        {#each days as d, i (d)}
          <div
            role="gridcell"
            class={cn(
              'border-l px-3 py-2.5 text-[0.75rem] whitespace-nowrap text-muted-foreground tabular-nums',
              d === today && 'bg-primary/4',
            )}
          >
            {#if totals[i]?.count}
              <span class="font-medium text-foreground">{hoursLabel(totals[i]?.minutes ?? 0)}</span
              >{` · ${totals[i]?.count}`}
            {:else}—{/if}
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

<style>
  .roster {
    --roster-name: 8.75rem;
    --roster-day: 6.25rem;
  }
  @media (min-width: 1280px) {
    .roster {
      --roster-name: 11rem;
      --roster-day: 5.25rem;
    }
  }
  @media (min-width: 1440px) {
    .roster {
      --roster-name: 13rem;
    }
  }
</style>
