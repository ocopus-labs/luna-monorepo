<script lang="ts">
  import { m } from '@ocopus/i18n/messages';
  import type { HTMLButtonAttributes } from 'svelte/elements';
  import Icon from '../icons/Icon.svelte';
  import type { IconName } from '../icons/registry';
  import { cn } from '../utils';

  /**
   * A table as a tile: the till's table picker (pos-redesign-brief §10), the
   * floor's Cards view and the seat pickers (tables-brief §4.6). A card,
   * because a table is a discrete thing you pick. Free tables show seats;
   * occupied ones the server's running total and how long they've been
   * seated (`warn` turns the time into the warning text token, words kept)
   * with an optional turn bar; booked ones their booking; unavailable ones
   * are disabled unless `selectable`. Status is always in text, never colour
   * alone.
   */
  interface Props extends Omit<HTMLButtonAttributes, 'children'> {
    name: string;
    status: 'free' | 'occupied' | 'reserved' | 'unavailable';
    /** Free: "4 seats". Occupied: the running total, preformatted. Reserved: "19:30 · Priya · 4". */
    detail: string;
    /** Occupied: "42 min". */
    elapsed?: string | null;
    warn?: boolean;
    selected?: boolean;
    /** A second muted line: "Booked 20:00", "No order yet", "Out of service". */
    note?: string | null;
    /** Occupied: share of the turn time (0…1) for the turn bar. */
    turn?: number | null;
    /** Seating pickers: fits the party (dashed accent outline). */
    fits?: boolean;
    /** Allow picking an unavailable tile ("Show all tables"). */
    selectable?: boolean;
    /**
     * A guest call from the table QR: a badge in the top row with the type
     * icon and the wait ("1:20"), in place of the seated time. `late` (past
     * 2 min) is the warning tone; `taken` (someone is on the way) is quiet.
     * `label` is read out with the name ("Bring the bill, waiting 1 minute").
     */
    call?: { icon: IconName; text: string; label: string; tone: 'open' | 'late' | 'taken' } | null;
  }

  let {
    name,
    status,
    detail,
    elapsed = null,
    warn = false,
    selected = false,
    note = null,
    turn = null,
    fits = false,
    selectable = false,
    call = null,
    class: className,
    ...rest
  }: Props = $props();

  const statusText = $derived(
    status === 'free'
      ? m.ui_table_free()
      : status === 'occupied'
        ? m.ui_table_occupied()
        : status === 'reserved'
          ? m.ui_table_booked()
          : m.ui_table_unavailable(),
  );
</script>

<button
  type="button"
  disabled={status === 'unavailable' && !selectable}
  aria-pressed={selected}
  class={cn(
    'relative flex h-24 w-full min-w-0 cursor-pointer flex-col items-start justify-between overflow-hidden rounded-2xl border p-3 text-left',
    'transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    status === 'free' && 'bg-card hover:bg-muted/50',
    status === 'occupied' && 'border-transparent bg-muted hover:bg-muted/70',
    status === 'reserved' &&
      'border-info/50 bg-info-soft text-info-soft-foreground hover:brightness-[0.98]',
    status === 'unavailable' && 'bg-card opacity-50',
    status === 'unavailable' && !selectable && 'cursor-not-allowed',
    fits && !selected && 'outline-2 outline-offset-2 outline-primary/70 outline-dashed',
    selected && 'border-transparent bg-accent ring-2 ring-primary/40',
    className,
  )}
  {...rest}
>
  <span class="flex w-full min-w-0 items-baseline justify-between gap-2">
    <!-- One sr-only run so the name reads "T1, Free, …": a hidden span beside visible text gets a space before its comma. -->
    <span class="truncate text-[1.0625rem] leading-6 font-semibold text-foreground"
      ><span aria-hidden="true">{name}</span><span class="sr-only"
        >{name}, {statusText},{call ? ` ${call.label},` : ''}</span
      ></span
    >
    {#if call}
      <span
        aria-hidden="true"
        data-call-badge
        class={cn(
          'inline-flex h-6 shrink-0 items-center gap-1 rounded-full pr-2 pl-1.5 text-[0.75rem] leading-none font-semibold tabular-nums',
          call.tone === 'late'
            ? 'bg-warning text-warning-foreground'
            : call.tone === 'taken'
              ? 'bg-background text-muted-foreground ring-1 ring-border'
              : 'bg-foreground text-background',
        )}
      >
        <Icon name={call.icon} size={16} />{call.text}
      </span>
    {:else if status === 'occupied' && elapsed && turn != null}
      <span
        class={cn(
          'shrink-0 text-[0.8125rem] leading-[1.125rem] tabular-nums',
          warn ? 'font-medium text-warning-soft-foreground' : 'text-muted-foreground',
        )}>{elapsed}</span
      >
    {/if}
  </span>
  <span class="flex w-full min-w-0 flex-col">
    <span
      class={cn(
        'truncate',
        status === 'occupied'
          ? 'text-[0.9375rem] leading-5 font-medium text-foreground tabular-nums'
          : status === 'reserved'
            ? 'text-[0.8125rem] leading-5 font-medium tabular-nums'
            : 'text-[0.8125rem] text-muted-foreground',
      )}>{detail}</span
    >
    {#if note}
      <span class="truncate text-[0.8125rem] leading-[1.125rem] text-muted-foreground tabular-nums"
        >{note}</span
      >
    {:else if status === 'occupied' && !turn}
      <!-- QA P3-3: wraps to a second line on a narrow tile instead of "Seated 1 …". -->
      <span
        data-seated
        class={cn(
          'line-clamp-2 text-[0.8125rem] leading-[1.125rem] break-words tabular-nums',
          warn ? 'font-medium text-warning-soft-foreground' : 'text-muted-foreground',
        )}>{elapsed ? m.ui_table_seated_for({ elapsed }) : m.ui_table_occupied()}</span
      >
    {/if}
  </span>
  {#if status === 'occupied' && turn != null}
    <span
      aria-hidden="true"
      class="absolute inset-x-3 bottom-2 h-[3px] overflow-hidden rounded-full bg-primary-ink/15"
    >
      <span
        class={cn('block h-full rounded-full', warn ? 'bg-warning' : 'bg-primary-ink')}
        style:width="{Math.min(1, Math.max(0, turn)) * 100}%"
      ></span>
    </span>
  {/if}
</button>
