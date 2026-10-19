<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import {
    formatDayKey,
    shiftTimesLong,
    shiftTimesShort,
    type RosterShift,
  } from '@ocopus/client-core';
  import { Button, cn } from '@ocopus/ui';
  import { toneBar } from './schedule';

  /**
   * A shift on the rota (team-brief §7.1; the one card here): compact times,
   * the template name, a 3 px bar in the template's categorical colour (D14),
   * "+1" overnight, and on today's column the attendance word. Radius 12,
   * at least 48 px tall. With `onclick` it is a button; without one it is a
   * plain, unfocusable box. The visible times start its accessible name and
   * the full form follows for screen readers (WCAG 2.5.3).
   */
  interface Props {
    shift: RosterShift;
    /** Whose shift, read first by screen readers. */
    who?: string;
    /** "In 08:55" or "Not in" on today's column (MANAGER+). */
    attendance?: { kind: 'in'; at: string } | { kind: 'not-in' } | null;
    /** Wider single-line layout (day view, lists). */
    wide?: boolean;
    showDate?: boolean;
    tabindex?: number;
    onclick?: () => void;
  }

  let {
    shift,
    who,
    attendance = null,
    wide = false,
    showDate = false,
    tabindex,
    onclick,
  }: Props = $props();

  const tip = $derived(
    `${shiftTimesLong(shift.startTime, shift.endTime)}${shift.template ? ` · ${shift.template.name}` : ''}${shift.notes ? `\n${shift.notes}` : ''}`,
  );
  const surface =
    'flex min-h-12 w-full overflow-hidden rounded-xl border bg-card text-left shadow-xs';
</script>

{#snippet body()}
  <span
    class={cn('mr-2 w-0.75 shrink-0 self-stretch', toneBar(shift.template?.color))}
    aria-hidden="true"
  ></span>
  <span
    class={cn(
      'flex min-w-0 flex-1 py-1.5 pr-2',
      wide ? 'flex-row items-baseline gap-3' : 'flex-col gap-0',
    )}
  >
    <span
      class="flex items-baseline gap-1 text-[0.8125rem] leading-5 font-semibold whitespace-nowrap text-foreground tabular-nums"
    >
      {#if who}<span class="sr-only">{who}, </span>{/if}
      {#if showDate}<span class="mr-1 font-medium text-muted-foreground"
          >{formatDayKey(shift.date)}</span
        >{/if}
      {shiftTimesShort(shift.startTime, shift.endTime)}
      {#if shift.overnight}<span class="text-[0.6875rem] font-medium text-muted-foreground">+1</span
        >{/if}
      <span class="sr-only"
        >, {shift.overnight
          ? m.team_chip_ends_next_day({ times: shiftTimesLong(shift.startTime, shift.endTime) })
          : shiftTimesLong(shift.startTime, shift.endTime)}</span
      >
    </span>
    {#if shift.template || attendance || shift.notes}
      <span
        class="flex min-w-0 items-center gap-1.5 text-[0.75rem] leading-4 font-normal text-muted-foreground"
      >
        {#if attendance?.kind === 'in'}
          <span class="shrink-0 font-medium text-foreground tabular-nums">{m.team_chip_in({ time: attendance.at })}</span>
        {:else if attendance?.kind === 'not-in'}
          <span class="shrink-0 font-medium text-warning-soft-foreground">{m.team_chip_not_in()}</span>
        {:else if shift.template}
          <span class="truncate">{shift.template.name}</span>
        {:else if shift.notes}
          <span class="truncate italic">{shift.notes}</span>
        {/if}
      </span>
    {/if}
  </span>
{/snippet}

{#if onclick}
  <Button
    variant="outline"
    {tabindex}
    {onclick}
    title={tip}
    data-shift={shift.id}
    class={cn(
      surface,
      'h-auto items-stretch justify-start gap-0 p-0 font-normal whitespace-normal hover:border-foreground/20 hover:bg-card',
    )}
  >
    {@render body()}
  </Button>
{:else}
  <div class={surface} title={tip} data-shift={shift.id}>{@render body()}</div>
{/if}
